import { randomBytes, timingSafeEqual } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  AccountResult,
  Friend,
  Party,
  PartyMember,
  QueueMode,
  QueueState,
  SocialAction,
  SocialState,
  SocialView,
} from '../shared/api';

// The game's link to the launcher. For each game start
// the launcher opens a named pipe with a random name and gives the game the name and a random key in environment
// variables (RV_PIPE, RV_PIPE_KEY), like the launch code: never on the command line, which the game logs. The game
// (R2Revive primedev/r2revive/gamelink.cpp) connects and sends the key first; until then the launcher sends nothing,
// since Windows lets other local programs open a pipe for reading. Then newline-delimited JSON:
//   launcher -> game  {"type":"social","connection","state","chat",   on hello and after every change (SocialView);
//                      "queue","online"}                              queue and Players Online since launcher 0.1.14
//                                                                     ("stats", GameStats: only made-up ones so far)
//                     {"type":"result","id","ok","error"?}           the answer to one action
//   game -> launcher  {"type":"hello","key","version"}
//                     {"type":"action","id","action":{kind,...}}     only the kinds in GAME_ACTIONS
//                     {"type":"status","playing"}                    in multiplayer (lobby or match) or not; version 2+
//                     {"type":"show","page":"party"}                 bring the launcher forward on that page (version 3)
// The game never holds the Revive session: its actions go through SocialManager and the api's checks.

/** What GameLink needs from SocialManager. */
export interface GameLinkSocial {
  readonly view: SocialView;
  on(event: 'view', listener: (view: SocialView) => void): unknown;
  off(event: 'view', listener: (view: SocialView) => void): unknown;
  act(action: SocialAction): Promise<AccountResult>;
}

/** What the game may ask for. Friends are removed in the launcher only; the game's party row can send a request. */
export const GAME_ACTIONS: ReadonlySet<string> = new Set([
  'add-friend',
  'invite',
  'accept-invite',
  'decline-invite',
  'leave-party',
  'chat',
  // Find Game: the leader's search and cancel; the api refuses them from members.
  'queue-search',
  'queue-cancel',
]);
export const LINK_VERSION = 3; // 2: the game sends status lines; 3: show lines
const HELLO_TIMEOUT_MS = 5000;
const MAX_LINE = 16 * 1024;
/** Actions the game may send in 10 seconds (the api limits again). */
const ACTIONS_PER_10S = 10;

export function defaultPipePath(name: string): string {
  return process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
}

function keyMatches(given: unknown, key: string): boolean {
  if (typeof given !== 'string' || given.length !== key.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(key));
}

export interface GameLinkOptions {
  pipePath?: (name: string) => string;
  /**
   * Testing aid (development runs only, REVIVE_FAKE_FRIENDS in main.ts): this many made-up friends are added to what
   * the game sees, in every presence and party state. They never reach the api; inviting one is refused there.
   */
  fakeFriends?: number;
  /**
   * Testing aid (development runs only, REVIVE_FAKE_PARTY in main.ts): the game sees a party with this many made-up
   * members beside you (added to your real party, or a made-up one you lead). They never reach the api.
   */
  fakeParty?: number;
  /**
   * Testing aid (development runs only, REVIVE_FAKE_QUEUE in main.ts): the game sees a queue offering the launch modes,
   * whatever the api says, and its search and cancel stay here: a search waits FAKE_QUEUE_STARTING_MS, then shows a
   * server starting until cancelled. It never finds a match (no server to join). Players Online shows 42 until the api
   * sends a count.
   */
  fakeQueue?: boolean;
  /**
   * Testing aid (development runs only, REVIVE_FAKE_STATS in main.ts): the game sees made-up stats in its lobby and
   * search screen. Without it there are none: Revive has no stats service yet.
   */
  fakeStats?: boolean;
  /** Called when the game enters or leaves multiplayer (the lobby or a match), or connects or goes. */
  onPlaying?: (playing: boolean) => void;
  /** Called when the game asks for the launcher on a page (its party row, in place of the EA profile). */
  onShow?: (page: 'party') => void;
}

const FAKE_NAMES = [
  'Ace',
  'Blitz',
  'Cobalt',
  'Drift',
  'Echo',
  'Flux',
  'Grit',
  'Hex',
  'Ion',
  'Jolt',
  'Kite',
  'Lynx',
];
const FAKE_PRESENCE: Friend['presence'][] = [
  { status: 'on_server', server: { id: 'fake-server', name: 'Revive Attrition #1' } },
  { status: 'in_game', server: null },
  { status: 'online', server: null },
  { status: 'offline', server: null },
];

/** Made-up friends for testing the game's friends menu: every presence, some in another party, invited or yours. */
export function fakeFriends(count: number): Friend[] {
  return Array.from({ length: Math.min(count, 300) }, (_, i) => {
    const n = i + 1;
    return {
      id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      name: `Fake_${FAKE_NAMES[i % FAKE_NAMES.length]}${String(n).padStart(2, '0')}`,
      since: new Date(0).toISOString(),
      presence: FAKE_PRESENCE[i % FAKE_PRESENCE.length]!,
      inParty: n % 11 === 0,
      inOtherParty: n % 5 === 0 && n % 11 !== 0,
      invited: n % 7 === 0 && n % 11 !== 0,
    };
  });
}

/** The fake queue's modes (the api's launch modes). */
export const FAKE_QUEUE_MODES: QueueMode[] = [
  { id: 'aitdm', name: 'Attrition', capacity: 12 },
  { id: 'ttdm', name: 'Titan Brawl', capacity: 10 },
  { id: 'lts', name: 'Last Titan Standing', capacity: 10 },
];
export const FAKE_QUEUE_STARTING_MS = 5000;

/** One point of the stats panel's graph; the game shows its details when the mouse is over it. */
export interface GameStatsPoint {
  /** Per game on average when the point is several games, like titanKills. */
  pilotKills: number;
  deaths: number;
  titanKills: number | null;
  /** How many games the point is and how they ended (a draw is neither); null for a minute of the last game. */
  games: number | null;
  wins: number | null;
  losses: number | null;
  /** Only for a point that is one game: its map (mp_drydock) and mode (aitdm). */
  map: string | null;
  mode: string | null;
}
/** One tab of the game's stats panel (R2Revive ui/revive_stats_panel.nut); null is unknown and shows as "--". */
export interface GameStatsWindow {
  /** The last this many games. */
  games: 1 | 10 | 100 | 1000;
  pilotKills: number | null;
  deaths: number | null;
  titanKills: number | null;
  wins: number | null;
  losses: number | null;
  /**
   * Oldest first, at most 20 points: one per minute for the last game, one per game for 10, and one per 5 games for 100
   * and per 50 for 1000.
   */
  graph: GameStatsPoint[] | null;
}
export interface GameStats {
  windows: GameStatsWindow[];
  /** Every game ever: each tab shows how far its K/D is above or below this one. Null hides that. */
  allTime: { pilotKills: number; deaths: number } | null;
}

/** Made-up stats for testing the game's stats panel. The last 1000 games have none, to show an empty tab. */
export function fakeStats(): GameStats {
  const unknown = { games: null, wins: null, losses: null, map: null, mode: null };
  // Pilot kills, deaths and titan kills; then what the point is.
  const minutes = [
    [0, 0, 0],
    [1, 1, 0],
    [2, 0, 1],
    [1, 1, 0],
    [0, 1, 0],
    [3, 0, 0],
    [2, 0, 1],
    [1, 1, 0],
    [3, 0, 0],
    [2, 1, 0],
    [1, 0, 0],
  ] as const;
  const games = [
    [8, 6, 2, 'win', 'mp_drydock', 'aitdm'],
    [12, 7, 3, 'win', 'mp_glitch', 'aitdm'],
    [5, 9, 1, 'loss', 'mp_forwardbase_kodai', 'aitdm'],
    [17, 5, 4, 'win', 'mp_eden', 'aitdm'],
    [11, 8, 2, 'loss', 'mp_black_water_canal', 'aitdm'],
    [9, 8, 2, 'loss', 'mp_homestead', 'ttdm'],
    [21, 4, 4, 'win', 'mp_angel_city', 'aitdm'],
    [14, 6, 3, 'win', 'mp_grave', 'aitdm'],
    [7, 10, 1, 'loss', 'mp_complex3', 'lts'],
    [16, 5, 2, 'win', 'mp_thaw', 'aitdm'],
  ] as const;
  // Averages of 5 games; the last number is how many of them were won.
  const groups = [
    [7.2, 9, 1.8, 2],
    [8, 8.6, 2, 2],
    [7.6, 8.8, 1.6, 3],
    [9.4, 8, 2.2, 2],
    [8.8, 8.4, 2, 3],
    [10.2, 7.8, 2.4, 3],
    [9, 8.2, 2.2, 2],
    [11.4, 7.4, 2.6, 3],
    [10.6, 7.6, 2.4, 3],
    [9.8, 8, 2.2, 2],
    [12, 7, 2.6, 3],
    [11.2, 7.2, 2.4, 3],
    [12.6, 6.8, 2.8, 4],
    [10.4, 7.6, 2.2, 2],
    [13, 6.6, 2.6, 4],
    [12.2, 6.8, 2.4, 3],
    [11.8, 7, 2.2, 3],
    [13.6, 6.2, 2.6, 4],
    [12.8, 6.4, 2.4, 3],
    [14.2, 6, 2.6, 3],
  ] as const;

  const window = (size: GameStatsWindow['games'], graph: GameStatsPoint[]): GameStatsWindow => {
    const total = (count: (point: GameStatsPoint) => number) =>
      Math.round(graph.reduce((sum, point) => sum + count(point), 0));
    return {
      games: size,
      pilotKills: total((p) => p.pilotKills * (p.games ?? 1)),
      deaths: total((p) => p.deaths * (p.games ?? 1)),
      titanKills: total((p) => (p.titanKills ?? 0) * (p.games ?? 1)),
      wins: total((p) => p.wins ?? 0),
      losses: total((p) => p.losses ?? 0),
      graph,
    };
  };
  return {
    allTime: { pilotKills: 9120, deaths: 6080 },
    windows: [
      {
        ...window(
          1,
          minutes.map(([pilotKills, deaths, titanKills]) => ({ ...unknown, pilotKills, deaths, titanKills })),
        ),
        wins: 1,
      },
      window(
        10,
        games.map(([pilotKills, deaths, titanKills, result, map, mode]) => ({
          pilotKills,
          deaths,
          titanKills,
          games: 1,
          wins: result === 'win' ? 1 : 0,
          losses: result === 'loss' ? 1 : 0,
          map,
          mode,
        })),
      ),
      window(
        100,
        groups.map(([pilotKills, deaths, titanKills, wins]) => ({
          ...unknown,
          pilotKills,
          deaths,
          titanKills,
          games: 5,
          wins,
          losses: 5 - wins,
        })),
      ),
      {
        games: 1000,
        pilotKills: null,
        deaths: null,
        titanKills: null,
        wins: null,
        losses: null,
        graph: null,
      },
    ],
  };
}

/** A party with made-up members for testing the game's lobby panel alone: the real one plus them, or one you lead. */
export function fakeParty(state: SocialState, count: number): Party {
  const fakes: PartyMember[] = Array.from({ length: Math.min(count, 15) }, (_, i) => ({
    id: `00000000-0000-4000-9000-${String(i + 1).padStart(12, '0')}`,
    name: `Fake_${FAKE_NAMES[i % FAKE_NAMES.length]}${String(i + 1).padStart(2, '0')}`,
    eaUid: null,
    joinedAt: new Date(0).toISOString(),
    presence: FAKE_PRESENCE[i % FAKE_PRESENCE.length]!,
  }));
  if (state.party) return { ...state.party, members: [...state.party.members, ...fakes] };
  const me: PartyMember = {
    id: state.me.id,
    name: state.me.name ?? 'You',
    eaUid: null,
    joinedAt: new Date(0).toISOString(),
    presence: { status: 'in_game', server: null },
  };
  return {
    id: '00000000-0000-4000-9000-ffffffffffff',
    leaderId: state.me.id,
    groupId: '00000000-0000-4000-9000-fffffffffffe',
    members: [me, ...fakes],
    invited: [],
  };
}

export class GameLink {
  private server: net.Server | null = null;
  /** The game, once it sent the key. */
  private client: net.Socket | null = null;
  private readonly onView = (view: SocialView) => this.sendView(view);
  private readonly pipePath: (name: string) => string;
  private readonly fakes: Friend[];
  private readonly fakeMembers: number;
  private readonly onPlaying: (playing: boolean) => void;
  private playingNow = false;
  private readonly onShow: (page: 'party') => void;
  private lastShow = 0;
  /** The fake queue's state (fakeQueue), or null when the real one goes to the game. */
  private fakeQueue: QueueState | null;
  private fakeQueueTimer: NodeJS.Timeout | null = null;
  private readonly stats: GameStats | null;

  constructor(
    private readonly social: GameLinkSocial,
    options: GameLinkOptions = {},
  ) {
    this.pipePath = options.pipePath ?? defaultPipePath;
    this.fakes = fakeFriends(options.fakeFriends ?? 0);
    this.fakeMembers = options.fakeParty ?? 0;
    this.fakeQueue = options.fakeQueue ? { offered: FAKE_QUEUE_MODES, search: null, lastEnded: null } : null;
    this.stats = options.fakeStats ? fakeStats() : null;
    this.onPlaying = options.onPlaying ?? (() => {});
    this.onShow = options.onShow ?? (() => {});
  }

  /** Whether a game is connected (tests, logs). */
  get connected(): boolean {
    return this.client !== null;
  }

  /** Whether a pipe is open: this launcher started the game in Revive mode. */
  get isOpen(): boolean {
    return this.server !== null;
  }

  /**
   * Whether the game is in multiplayer (the lobby or a match), for presence: party members count as there to play only
   * then. A game from before link version 2 does not say, so it counts from the moment it connects.
   */
  get playing(): boolean {
    return this.playingNow;
  }

  /** Opens a fresh pipe, closing any earlier one, and returns the environment variables for the game. */
  async open(): Promise<Record<string, string>> {
    this.close();
    const name = `revivefps-${randomBytes(16).toString('hex')}`;
    const key = randomBytes(32).toString('hex');
    const pipe = this.pipePath(name);
    const server = net.createServer((socket) => this.accept(socket, key));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(pipe, () => {
        server.off('error', reject);
        resolve();
      });
    });
    server.on('error', () => {
      // A failed connection; the pipe stays open for the next.
    });
    this.server = server;
    this.social.on('view', this.onView);
    return { RV_PIPE: pipe, RV_PIPE_KEY: key };
  }

  /** Closes the pipe and the game's connection (the game exited, or the launcher quits). */
  close(): void {
    if (this.fakeQueueTimer) clearTimeout(this.fakeQueueTimer);
    this.fakeQueueTimer = null;
    if (this.fakeQueue) this.fakeQueue = { ...this.fakeQueue, search: null };
    this.social.off('view', this.onView);
    this.client?.destroy();
    this.client = null;
    this.setPlaying(false);
    this.server?.close();
    this.server = null;
  }

  private accept(socket: net.Socket, key: string) {
    let hello = false;
    let buffer = '';
    const recent: number[] = [];
    socket.setEncoding('utf8');
    const timer = setTimeout(() => socket.destroy(), HELLO_TIMEOUT_MS);
    socket.on('error', () => {
      // A close follows.
    });
    socket.on('close', () => {
      clearTimeout(timer);
      if (this.client === socket) {
        this.client = null;
        this.setPlaying(false);
      }
    });
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (line.length > MAX_LINE) return void socket.destroy();
        let message: {
          type?: unknown;
          key?: unknown;
          id?: unknown;
          action?: unknown;
          version?: unknown;
          playing?: unknown;
          page?: unknown;
        };
        try {
          message = JSON.parse(line) as typeof message;
        } catch {
          return void socket.destroy();
        }
        if (!hello) {
          if (message?.type !== 'hello' || !keyMatches(message.key, key)) return void socket.destroy();
          hello = true;
          clearTimeout(timer);
          // A restarted game process takes over.
          if (this.client && this.client !== socket) this.client.destroy();
          this.client = socket;
          this.sendView(this.social.view);
          this.setPlaying(!(typeof message.version === 'number' && message.version >= 2));
          continue;
        }
        if (message?.type === 'status') {
          if (typeof message.playing === 'boolean' && this.client === socket)
            this.setPlaying(message.playing);
          continue;
        }
        if (message?.type === 'show') {
          // A click in the game; one a second is plenty.
          const at = Date.now();
          if (message.page === 'party' && this.client === socket && at - this.lastShow >= 1000) {
            this.lastShow = at;
            this.onShow('party');
          }
          continue;
        }
        if (message?.type !== 'action') continue;
        const now = Date.now();
        while (recent.length > 0 && now - recent[0]! >= 10_000) recent.shift();
        if (recent.length >= ACTIONS_PER_10S) {
          this.reply(socket, message.id, { ok: false, error: 'Too many actions. Wait a moment.' });
          continue;
        }
        recent.push(now);
        void this.act(socket, message.id, message.action);
      }
      if (buffer.length > MAX_LINE) socket.destroy();
    });
  }

  private async act(socket: net.Socket, id: unknown, action: unknown) {
    const kind = (action as { kind?: unknown } | null)?.kind;
    if (typeof kind !== 'string' || !GAME_ACTIONS.has(kind)) {
      this.reply(socket, id, { ok: false, error: 'The game cannot do that.' });
      return;
    }
    let result: AccountResult;
    try {
      result =
        this.fakeQueue && (kind === 'queue-search' || kind === 'queue-cancel')
          ? this.fakeQueueAct(action as SocialAction)
          : await this.social.act(action as SocialAction);
    } catch {
      result = { ok: false, error: 'That did not work. Try again.' };
    }
    this.reply(socket, id, result);
  }

  /** The fake queue's search and cancel (fakeQueue): searching, then a server starting, never a match. */
  private fakeQueueAct(action: SocialAction): AccountResult {
    const queue = this.fakeQueue!;
    if (this.fakeQueueTimer) clearTimeout(this.fakeQueueTimer);
    this.fakeQueueTimer = null;
    if (action.kind === 'queue-cancel') {
      if (!queue.search) return { ok: false, error: 'There is no search to cancel.' };
      this.fakeQueue = {
        ...queue,
        search: null,
        lastEnded: { reason: 'cancelled', at: new Date().toISOString() },
      };
    } else if (action.kind === 'queue-search') {
      const modes = Array.isArray(action.modes)
        ? action.modes.filter((m) => FAKE_QUEUE_MODES.some((o) => o.id === m))
        : [];
      if (modes.length === 0) return { ok: false, error: 'Pick at least one of the modes on offer.' };
      const me = this.social.view.state?.me.id ?? '00000000-0000-4000-8000-000000000000';
      this.fakeQueue = {
        ...queue,
        lastEnded: null,
        search: {
          ticketId: '00000000-0000-4000-a000-000000000001',
          leaderId: me,
          modes,
          since: new Date().toISOString(),
          stage: 'searching',
          match: null,
        },
      };
      this.fakeQueueTimer = setTimeout(() => {
        this.fakeQueueTimer = null;
        const search = this.fakeQueue?.search;
        if (!search) return;
        this.fakeQueue = { ...this.fakeQueue!, search: { ...search, stage: 'starting' } };
        this.sendView(this.social.view);
      }, FAKE_QUEUE_STARTING_MS);
      this.fakeQueueTimer.unref?.();
    }
    this.sendView(this.social.view);
    return { ok: true };
  }

  private reply(socket: net.Socket, id: unknown, result: AccountResult) {
    if (typeof id !== 'number' || !Number.isInteger(id)) return;
    this.write(socket, {
      type: 'result',
      id,
      ok: result.ok,
      ...(result.error ? { error: result.error } : {}),
    });
  }

  private sendView(view: SocialView) {
    if (!this.client) return;
    let state = view.state;
    if (state && this.fakes.length > 0) state = { ...state, friends: [...state.friends, ...this.fakes] };
    if (state && this.fakeMembers > 0) state = { ...state, party: fakeParty(state, this.fakeMembers) };
    const fake = this.fakeQueue ? { queue: this.fakeQueue, online: view.online ?? 42 } : {};
    const stats = this.stats ? { stats: this.stats } : {};
    this.write(this.client, { type: 'social', ...view, state, ...fake, ...stats });
  }

  private setPlaying(playing: boolean) {
    if (playing === this.playingNow) return;
    this.playingNow = playing;
    this.onPlaying(playing);
  }

  private write(socket: net.Socket, message: object) {
    if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
  }
}
