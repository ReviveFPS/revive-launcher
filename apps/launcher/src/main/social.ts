import { EventEmitter } from 'node:events';
import {
  CHAT_MAX_LENGTH,
  type AccountResult,
  type AccountState,
  type ChatMessage,
  type IncomingInvite,
  type PlayerSearch,
  type QueueState,
  type SocialAction,
  type SocialState,
  type SocialView,
} from '../shared/api';
import { errorMessage, UNREACHABLE_MESSAGE, type ApiAnswer } from './account';

// Friends and parties in the launcher. While signed in, the launcher keeps one WebSocket to the api
// (/v1/live). The api sends the player's whole social state on connect and after every change, so this only keeps the
// latest one; after a reconnect it simply gets a fresh one. The launcher tells the api whether the game is running
// (presence). Actions go over HTTPS, and their answer is the new state.
//
// Party chat: every state push carries the party's chat since you joined, and new lines arrive one by one
// ({type: "chat"}); lines are matched by id, so the answer to your own message and its relay make one line.
//
// The queue rides along: every state push carries the player's queue state (`queue`), the leader's search and
// cancel go over HTTPS like the other actions, and their answer is the new queue state. The api also sends Players
// Online ({type: "online", players}) when it changes; the launcher says whether its game is open in Revive mode
// (`revive` in its game message), which that count is made of. Titanfall 2 players on Steam come the same way
// ({type: "steam", players}, null while the api does not know), for the Play page's EA servers counter.

/** What SocialManager needs from AccountManager. */
export interface SocialAccount {
  readonly state: AccountState;
  on(event: 'state', listener: (state: AccountState) => void): unknown;
  authorized(method: 'GET' | 'POST', path: string, body?: object): Promise<ApiAnswer | null>;
  liveToken(): string | null;
  confirm(): Promise<void>;
}

/** The parts of the WebSocket API used here (Electron's built-in one, or a fake in tests). */
export interface LiveSocket {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(code?: number): void;
}

export type OpenSocket = (url: string, headers: Record<string, string>) => LiveSocket;

export interface SocialManagerOptions {
  apiUrl: string;
  account: SocialAccount;
  open?: OpenSocket;
  /** Reconnect delays grow from this to 30 seconds. */
  retryBaseMs?: number;
}

const OPEN = 1;
/** Close codes from the api's hub. */
const CLOSE_SESSION_ENDED = 4001;
const CLOSE_REPLACED = 4002;
const RETRY_MAX_MS = 30_000;
/** Chat lines kept for the Party page (the api keeps at most 50 per party). */
const CHAT_KEEP = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Electron's (Node's) WebSocket accepts headers in its second argument, which the DOM typings do not show. */
const openWebSocket: OpenSocket = (url, headers) => {
  const Socket = WebSocket as unknown as new (
    url: string,
    init: { headers: Record<string, string> },
  ) => LiveSocket;
  return new Socket(url, { headers });
};

function isState(value: unknown): value is SocialState {
  const state = value as SocialState | null;
  return (
    !!state &&
    typeof state.me?.id === 'string' &&
    Array.isArray(state.friends) &&
    Array.isArray(state.invites) &&
    Array.isArray(state.requests?.incoming) &&
    Array.isArray(state.requests?.outgoing)
  );
}

const isDate = (value: unknown) => typeof value === 'string' && !Number.isNaN(Date.parse(value));

function isQueue(value: unknown): value is QueueState {
  const queue = value as QueueState | null;
  if (!queue || !Array.isArray(queue.offered)) return false;
  const modesOk = queue.offered.every(
    (m) => typeof m?.id === 'string' && typeof m.name === 'string' && typeof m.capacity === 'number',
  );
  const search = queue.search;
  const match = search?.match;
  const searchOk =
    search === null ||
    (typeof search === 'object' &&
      typeof search.ticketId === 'string' &&
      typeof search.leaderId === 'string' &&
      Array.isArray(search.modes) &&
      search.modes.every((m) => typeof m === 'string') &&
      isDate(search.since) &&
      ['searching', 'starting', 'matched'].includes(search.stage) &&
      (match === null ||
        (typeof match === 'object' &&
          typeof match.id === 'string' &&
          typeof match.mode === 'string' &&
          typeof match.map === 'string' &&
          (match.serverId === null || typeof match.serverId === 'string') &&
          typeof match.team === 'number' &&
          typeof match.admitted === 'boolean' &&
          (match.reservedUntil === null || isDate(match.reservedUntil)))));
  const ended = queue.lastEnded;
  const endedOk = ended === null || (typeof ended?.reason === 'string' && isDate(ended.at));
  return modesOk && searchOk && endedOk;
}

function isChatMessage(value: unknown): value is ChatMessage {
  const line = value as ChatMessage | null;
  return (
    !!line &&
    typeof line.id === 'string' &&
    typeof line.text === 'string' &&
    typeof line.at === 'string' &&
    typeof line.from?.id === 'string' &&
    typeof line.from?.name === 'string'
  );
}

/** The HTTP call for an action, or null when the renderer sent something malformed. */
function route(action: SocialAction): { path: string; body?: object } | null {
  const id = (value: unknown) => (typeof value === 'string' && UUID.test(value) ? value : null);
  switch (action?.kind) {
    case 'add-friend':
    case 'remove-friend': {
      const playerId = id(action.playerId);
      const verb = action.kind === 'add-friend' ? 'add' : 'remove';
      return playerId ? { path: `/v1/friends/${playerId}/${verb}` } : null;
    }
    case 'invite': {
      const playerId = id(action.playerId);
      return playerId ? { path: '/v1/party/invites', body: { playerId } } : null;
    }
    case 'accept-invite':
    case 'decline-invite':
    case 'cancel-invite': {
      const inviteId = id(action.inviteId);
      const verb = action.kind.replace('-invite', '');
      return inviteId ? { path: `/v1/party/invites/${inviteId}/${verb}` } : null;
    }
    case 'leave-party':
      return { path: '/v1/party/leave' };
    case 'remove-member': {
      const playerId = id(action.playerId);
      return playerId ? { path: `/v1/party/members/${playerId}/remove` } : null;
    }
    case 'make-leader': {
      const playerId = id(action.playerId);
      return playerId ? { path: '/v1/party/leader', body: { playerId } } : null;
    }
    default:
      return null;
  }
}

export class SocialManager extends EventEmitter<{ view: [SocialView]; invite: [IncomingInvite] }> {
  private current: SocialView = {
    connection: 'off',
    state: null,
    chat: [],
    queue: null,
    online: null,
    steam: null,
  };
  private socket: LiveSocket | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private attempts = 0;
  private gameRunning = false;
  private reviveOpen = false;
  /** Invitations already announced, so a reconnect does not announce them again. */
  private announced = new Set<string>();
  private readonly open: OpenSocket;
  private readonly retryBaseMs: number;

  constructor(private readonly options: SocialManagerOptions) {
    super();
    this.open = options.open ?? openWebSocket;
    this.retryBaseMs = options.retryBaseMs ?? 1000;
    options.account.on('state', (state) => this.onAccount(state));
  }

  get view(): SocialView {
    return this.current;
  }

  /** Connects if already signed in (later sign-ins connect by themselves). */
  start(): void {
    this.onAccount(this.options.account.state);
  }

  /**
   * Whether the game is running, for presence, and whether it is open in Revive mode (any menu or on a server), for
   * Players Online; sent now and after every reconnect.
   */
  setGameRunning(running: boolean, reviveOpen = false): void {
    if (running === this.gameRunning && reviveOpen === this.reviveOpen) return;
    this.gameRunning = running;
    this.reviveOpen = reviveOpen;
    this.sendGame();
  }

  async search(name: unknown): Promise<PlayerSearch> {
    if (typeof name !== 'string' || name.trim().length < 3 || name.length > 32) {
      return { ok: false, error: 'Type at least 3 characters of the EA ID.' };
    }
    const answer = await this.options.account.authorized(
      'GET',
      `/v1/players?name=${encodeURIComponent(name.trim())}`,
    );
    if (!answer) return { ok: false, error: UNREACHABLE_MESSAGE };
    const players = (answer.body as { players?: unknown } | null)?.players;
    if (answer.status === 200 && Array.isArray(players)) return { ok: true, players };
    return { ok: false, error: errorMessage(answer.body, 'Searching failed. Try again.') };
  }

  async act(action: SocialAction): Promise<AccountResult> {
    if (action?.kind === 'chat') return this.chat(action.text);
    if (action?.kind === 'queue-search') return this.queueAction('/v1/queue/search', { modes: action.modes });
    if (action?.kind === 'queue-cancel') return this.queueAction('/v1/queue/cancel');
    const call = route(action);
    if (!call) return { ok: false, error: 'That did not work. Try again.' };
    const answer = await this.options.account.authorized('POST', call.path, call.body);
    if (!answer) return { ok: false, error: UNREACHABLE_MESSAGE };
    if (answer.status === 200 && isState(answer.body)) {
      this.setState(answer.body);
      return { ok: true };
    }
    return { ok: false, error: errorMessage(answer.body, 'That did not work. Try again.') };
  }

  /** The leader's search or cancel; the answer is the new queue state. */
  private async queueAction(path: string, body?: { modes: unknown }): Promise<AccountResult> {
    if (body) {
      const modes = body.modes;
      const valid =
        Array.isArray(modes) &&
        modes.length >= 1 &&
        modes.length <= 32 &&
        modes.every((m) => typeof m === 'string' && /^[a-z0-9_]{1,64}$/.test(m));
      if (!valid) return { ok: false, error: 'Choose at least one mode first.' };
    }
    const answer = await this.options.account.authorized('POST', path, body);
    if (!answer) return { ok: false, error: UNREACHABLE_MESSAGE };
    if (answer.status === 200 && isQueue(answer.body)) {
      this.publish({ ...this.current, queue: answer.body });
      return { ok: true };
    }
    return { ok: false, error: errorMessage(answer.body, 'That did not work. Try again.') };
  }

  private async chat(text: unknown): Promise<AccountResult> {
    if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'Type a message first.' };
    if ([...text.trim()].length > CHAT_MAX_LENGTH)
      return { ok: false, error: `A message can be at most ${CHAT_MAX_LENGTH} characters.` };
    const answer = await this.options.account.authorized('POST', '/v1/party/chat', { text });
    if (!answer) return { ok: false, error: UNREACHABLE_MESSAGE };
    const message = (answer.body as { message?: unknown } | null)?.message;
    if (answer.status === 200 && isChatMessage(message)) {
      this.addLine(message);
      return { ok: true };
    }
    return { ok: false, error: errorMessage(answer.body, 'Your message was not sent. Try again.') };
  }

  /** Closes the connection for good (the launcher is quitting). */
  stop(): void {
    this.disconnect();
  }

  private onAccount(state: AccountState) {
    if (state.kind === 'signed-in') {
      if (!this.socket && !this.retryTimer) this.connect();
      // The first game start links the EA account (the public name); the api does not push that, so ask.
      if (state.eaName && this.current.state && !this.current.state.me.name) void this.refresh();
    } else if (state.kind === 'signed-out') {
      this.disconnect();
      this.announced.clear();
      this.publish({ connection: 'off', state: null, chat: [], queue: null, online: null, steam: null });
    }
  }

  private async refresh() {
    const answer = await this.options.account.authorized('GET', '/v1/social');
    if (answer?.status === 200 && isState(answer.body)) this.setState(answer.body);
  }

  private connect() {
    const token = this.options.account.liveToken();
    if (!token) return;
    const url = `${this.options.apiUrl.replace(/^http/, 'ws')}/v1/live`;
    let socket: LiveSocket;
    try {
      socket = this.open(url, { authorization: `Bearer ${token}` });
    } catch {
      this.scheduleRetry();
      return;
    }
    this.socket = socket;
    this.publish({ ...this.current, connection: this.attempts > 0 ? 'reconnecting' : 'connecting' });

    socket.onopen = () => {
      this.attempts = 0;
      this.publish({ ...this.current, connection: 'live' });
      this.sendGame();
    };
    socket.onmessage = (event) => {
      try {
        const message = JSON.parse(String(event.data)) as {
          type?: unknown;
          state?: unknown;
          chat?: unknown;
          queue?: unknown;
          players?: unknown;
          partyId?: unknown;
          message?: unknown;
        };
        if (message.type === 'social' && isState(message.state)) {
          const chat = Array.isArray(message.chat) ? message.chat.filter(isChatMessage) : undefined;
          // An api without the queue sends no `queue`; a malformed one keeps the last good one.
          const queue =
            message.queue === undefined ? null : isQueue(message.queue) ? message.queue : undefined;
          this.setState(message.state, chat, queue);
        } else if (
          message.type === 'online' &&
          typeof message.players === 'number' &&
          Number.isInteger(message.players) &&
          message.players >= 0
        ) {
          if (message.players !== this.current.online)
            this.publish({ ...this.current, online: message.players });
        } else if (
          message.type === 'steam' &&
          (message.players === null ||
            (typeof message.players === 'number' &&
              Number.isInteger(message.players) &&
              message.players >= 0))
        ) {
          if (message.players !== this.current.steam)
            this.publish({ ...this.current, steam: message.players });
        } else if (
          message.type === 'chat' &&
          isChatMessage(message.message) &&
          message.partyId === this.current.state?.party?.id
        ) {
          this.addLine(message.message);
        }
      } catch {
        // Not a message for this launcher version.
      }
    };
    socket.onerror = () => {
      // A close follows.
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (event.code === CLOSE_REPLACED) {
        // Another launcher with this session took over.
        this.publish({ ...this.current, connection: 'off' });
        return;
      }
      if (event.code === CLOSE_SESSION_ENDED) {
        // The api signs this launcher out when it confirms the session is gone; otherwise, try again.
        void this.options.account.confirm().then(() => {
          if (this.options.account.state.kind === 'signed-in') this.scheduleRetry();
        });
        return;
      }
      this.scheduleRetry();
    };
  }

  private scheduleRetry() {
    if (this.retryTimer || this.options.account.state.kind !== 'signed-in') return;
    const delay = Math.min(RETRY_MAX_MS, this.retryBaseMs * 2 ** this.attempts);
    this.attempts += 1;
    this.publish({ ...this.current, connection: 'reconnecting' });
    // Some spread, so launchers do not all come back in the same second after an api restart.
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = null;
        if (this.options.account.state.kind === 'signed-in') this.connect();
      },
      delay * (0.75 + Math.random() * 0.5),
    );
  }

  private disconnect() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.attempts = 0;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onclose = null;
      try {
        socket.close(1000);
      } catch {
        // Already closed.
      }
    }
  }

  private sendGame() {
    if (this.socket?.readyState !== OPEN) return;
    this.socket.send(JSON.stringify({ type: 'game', running: this.gameRunning, revive: this.reviveOpen }));
  }

  /**
   * `chat`: the history that came with a push; without it, the lines are kept while the party stays the same.
   * `queue`: the queue state that came with it; undefined keeps the last one.
   */
  private setState(state: SocialState, chat?: ChatMessage[], queue?: QueueState | null) {
    for (const invite of state.invites) {
      if (!this.announced.has(invite.id)) this.emit('invite', invite);
    }
    this.announced = new Set(state.invites.map((i) => i.id));
    const sameParty = !!state.party && state.party.id === this.current.state?.party?.id;
    const lines = chat
      ? this.merge(sameParty ? this.current.chat : [], chat)
      : sameParty
        ? this.current.chat
        : [];
    this.publish({
      ...this.current,
      state,
      chat: state.party ? lines : [],
      queue: queue === undefined ? this.current.queue : queue,
    });
  }

  private addLine(line: ChatMessage) {
    if (!this.current.state?.party) return;
    this.publish({ ...this.current, chat: this.merge(this.current.chat, [line]) });
  }

  /** Both lists' lines once each (by id), oldest first, at most CHAT_KEEP. */
  private merge(a: ChatMessage[], b: ChatMessage[]): ChatMessage[] {
    const byId = new Map<string, ChatMessage>();
    for (const line of [...a, ...b]) byId.set(line.id, line);
    return [...byId.values()].sort((x, y) => x.at.localeCompare(y.at)).slice(-CHAT_KEEP);
  }

  private publish(view: SocialView) {
    this.current = view;
    this.emit('view', view);
  }
}
