import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountState, ChatMessage, SocialState, SocialView } from '../src/shared/api';
import type { ApiAnswer } from '../src/main/account';
import { SocialManager, type LiveSocket, type SocialAccount } from '../src/main/social';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const INVITE = '33333333-3333-4333-8333-333333333333';

function socialState(overrides: Partial<SocialState> = {}): SocialState {
  return {
    me: { id: A, name: 'PilotA' },
    party: null,
    invites: [],
    friends: [],
    requests: { incoming: [], outgoing: [] },
    limits: { partySize: 6 },
    ...overrides,
  };
}

class FakeAccount extends EventEmitter implements SocialAccount {
  state: AccountState = {
    kind: 'signed-in',
    accountId: A,
    email: 'a@example.test',
    offline: false,
    eaName: 'PilotA',
    eaKnown: true,
  };
  calls: { method: string; path: string; body?: object }[] = [];
  answer: ApiAnswer | null = { status: 200, body: socialState() };
  confirm = vi.fn(async () => {});

  async authorized(method: 'GET' | 'POST', path: string, body?: object) {
    this.calls.push({ method, path, body });
    return this.answer;
  }

  liveToken() {
    return this.state.kind === 'signed-in' ? 'rv_token' : null;
  }

  set(state: AccountState) {
    this.state = state;
    this.emit('state', state);
  }
}

class FakeSocket implements LiveSocket {
  readyState = 0;
  sent: string[] = [];
  closedWith: number | undefined;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
  ) {}

  send(data: string) {
    this.sent.push(data);
  }

  close(code?: number) {
    this.closedWith = code;
    this.readyState = 3;
  }

  // Test controls.
  accept() {
    this.readyState = 1;
    this.onopen?.();
  }

  push(state: SocialState, chat?: ChatMessage[]) {
    this.onmessage?.({ data: JSON.stringify({ type: 'social', state, chat }) });
  }

  line(partyId: string, message: ChatMessage) {
    this.onmessage?.({ data: JSON.stringify({ type: 'chat', partyId, message }) });
  }

  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

function setup() {
  const account = new FakeAccount();
  const sockets: FakeSocket[] = [];
  const social = new SocialManager({
    apiUrl: 'https://api.example.test',
    account,
    open: (url, headers) => {
      const socket = new FakeSocket(url, headers);
      sockets.push(socket);
      return socket;
    },
    retryBaseMs: 1000,
  });
  const views: SocialView[] = [];
  social.on('view', (view) => views.push(view));
  return { account, sockets, social, views };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('SocialManager', () => {
  it('connects with the session in the Authorization header and reports the game on connect', () => {
    const { sockets, social, views } = setup();
    social.setGameRunning(true);
    social.start();
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe('wss://api.example.test/v1/live');
    expect(sockets[0]?.headers).toEqual({ authorization: 'Bearer rv_token' });
    expect(views.at(-1)?.connection).toBe('connecting');

    sockets[0]?.accept();
    expect(views.at(-1)?.connection).toBe('live');
    expect(sockets[0]?.sent).toEqual([JSON.stringify({ type: 'game', running: true, revive: false })]);
    social.setGameRunning(false);
    expect(sockets[0]?.sent.at(-1)).toBe(JSON.stringify({ type: 'game', running: false, revive: false }));
    // Revive open on the main menu: not "in game" for presence, but counted in Players Online.
    social.setGameRunning(false, true);
    expect(sockets[0]?.sent.at(-1)).toBe(JSON.stringify({ type: 'game', running: false, revive: true }));
    const sent = sockets[0]?.sent.length;
    social.setGameRunning(false, true);
    expect(sockets[0]?.sent.length).toBe(sent);
  });

  it('keeps the queue state from pushes and the Players Online count', () => {
    const { sockets, social } = setup();
    social.start();
    sockets[0]?.accept();
    const queue = {
      offered: [{ id: 'aitdm', name: 'Attrition', capacity: 12 }],
      search: {
        ticketId: INVITE,
        leaderId: A,
        modes: ['aitdm'],
        since: '2026-12-02T06:00:00.000Z',
        stage: 'matched',
        match: {
          id: B,
          mode: 'aitdm',
          map: 'mp_grave',
          serverId: 'de22b146e5152a18fa941a5c219f3d19',
          team: 2,
          admitted: false,
          reservedUntil: '2026-12-02T06:02:00.000Z',
        },
      },
      lastEnded: null,
    };
    sockets[0]?.onmessage?.({ data: JSON.stringify({ type: 'social', state: socialState(), queue }) });
    expect(social.view.queue).toEqual(queue);
    // A malformed queue keeps the last good one; a push without one (an api without the queue) clears it.
    sockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'social', state: socialState(), queue: { offered: 'nope' } }),
    });
    expect(social.view.queue).toEqual(queue);
    sockets[0]?.push(socialState());
    expect(social.view.queue).toBeNull();

    sockets[0]?.onmessage?.({ data: JSON.stringify({ type: 'online', players: 7 }) });
    expect(social.view.online).toBe(7);
    sockets[0]?.onmessage?.({ data: JSON.stringify({ type: 'online', players: -1 }) });
    sockets[0]?.onmessage?.({ data: JSON.stringify({ type: 'online', players: 'many' }) });
    expect(social.view.online).toBe(7);

    // Steam's count for the EA servers counter: a number, or null when the api no longer knows it.
    expect(social.view.steam).toBeNull();
    sockets[0]?.onmessage?.({ data: JSON.stringify({ type: 'steam', players: 1234 }) });
    expect(social.view.steam).toBe(1234);
    sockets[0]?.onmessage?.({ data: JSON.stringify({ type: 'steam', players: 2.5 }) });
    sockets[0]?.onmessage?.({ data: JSON.stringify({ type: 'steam', players: 'lots' }) });
    expect(social.view.steam).toBe(1234);
    sockets[0]?.onmessage?.({ data: JSON.stringify({ type: 'steam', players: null }) });
    expect(social.view.steam).toBeNull();
    expect(social.view.online).toBe(7);
  });

  it('sends the leader’s search and cancel and keeps the queue state they answer with', async () => {
    const { account, social } = setup();
    social.start();
    const queue = {
      offered: [{ id: 'aitdm', name: 'Attrition', capacity: 12 }],
      search: {
        ticketId: INVITE,
        leaderId: A,
        modes: ['aitdm'],
        since: '2026-12-02T06:00:00.000Z',
        stage: 'searching',
        match: null,
      },
      lastEnded: null,
    };
    account.answer = { status: 200, body: queue };
    await expect(social.act({ kind: 'queue-search', modes: ['aitdm'] })).resolves.toEqual({ ok: true });
    expect(account.calls.at(-1)).toEqual({
      method: 'POST',
      path: '/v1/queue/search',
      body: { modes: ['aitdm'] },
    });
    expect(social.view.queue).toEqual(queue);

    account.answer = { status: 200, body: { ...queue, search: null } };
    await expect(social.act({ kind: 'queue-cancel' })).resolves.toEqual({ ok: true });
    expect(account.calls.at(-1)).toEqual({ method: 'POST', path: '/v1/queue/cancel', body: undefined });
    expect(social.view.queue?.search).toBeNull();

    // Bad modes never reach the api; the api's refusal comes back as its message.
    const calls = account.calls.length;
    for (const modes of [[], ['Attrition!'], 'aitdm']) {
      const result = await social.act({ kind: 'queue-search', modes: modes as string[] });
      expect(result.ok).toBe(false);
    }
    expect(account.calls.length).toBe(calls);
    const refusal = 'Only the party leader can start or stop a search.';
    account.answer = { status: 403, body: { error: { code: 'not_leader', message: refusal } } };
    await expect(social.act({ kind: 'queue-search', modes: ['aitdm'] })).resolves.toEqual({
      ok: false,
      error: refusal,
    });
  });

  it('keeps the pushed state and announces each invitation once', () => {
    const { sockets, social } = setup();
    const announced: string[] = [];
    social.on('invite', (invite) => announced.push(invite.from.name));
    social.start();
    sockets[0]?.accept();
    const invite = {
      id: INVITE,
      from: { id: B, name: 'PilotB' },
      partyId: B,
      leader: { id: B, name: 'PilotB' },
      size: 1,
      expiresAt: '2026-11-27T12:05:00.000Z',
    };
    sockets[0]?.push(socialState({ invites: [invite] }));
    sockets[0]?.push(socialState({ invites: [invite] }));
    expect(announced).toEqual(['PilotB']);
    expect(social.view.state?.invites).toHaveLength(1);
    // Garbage is ignored.
    sockets[0]?.onmessage?.({ data: 'not json' });
    sockets[0]?.onmessage?.({ data: JSON.stringify({ type: 'social', state: { nope: true } }) });
    expect(social.view.state?.invites).toHaveLength(1);
  });

  it('reconnects with growing delays after a drop, keeping the last state', () => {
    vi.useFakeTimers();
    const { sockets, social, views } = setup();
    social.start();
    sockets[0]?.accept();
    sockets[0]?.push(socialState());
    sockets[0]?.drop();
    expect(views.at(-1)).toMatchObject({ connection: 'reconnecting', state: { me: { id: A } } });

    vi.advanceTimersByTime(1250);
    expect(sockets).toHaveLength(2);
    sockets[1]?.drop();
    vi.advanceTimersByTime(1400);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1200);
    expect(sockets).toHaveLength(3);
    sockets[2]?.accept();
    expect(views.at(-1)?.connection).toBe('live');
  });

  it('checks the session when the api says it ended, and stops when signed out', async () => {
    vi.useFakeTimers();
    const { account, sockets, social, views } = setup();
    account.confirm.mockImplementation(async () => {
      account.set({ kind: 'signed-out' });
    });
    social.start();
    sockets[0]?.accept();
    sockets[0]?.drop(4001);
    await vi.runAllTimersAsync();
    expect(account.confirm).toHaveBeenCalledOnce();
    expect(views.at(-1)).toEqual({
      connection: 'off',
      state: null,
      chat: [],
      queue: null,
      online: null,
      steam: null,
    });
    expect(sockets).toHaveLength(1);
  });

  it('does not reconnect when another launcher took the connection over', () => {
    vi.useFakeTimers();
    const { sockets, social } = setup();
    social.start();
    sockets[0]?.accept();
    sockets[0]?.drop(4002);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    expect(social.view.connection).toBe('off');
  });

  it('sends actions to the right routes and takes the answer as the new state', async () => {
    const { account, social } = setup();
    const party = socialState({
      party: { id: B, leaderId: A, groupId: B, members: [], invited: [] },
    });
    account.answer = { status: 200, body: party };
    expect(await social.act({ kind: 'invite', playerId: B })).toEqual({ ok: true });
    expect(account.calls.at(-1)).toEqual({
      method: 'POST',
      path: '/v1/party/invites',
      body: { playerId: B },
    });
    expect(social.view.state?.party?.id).toBe(B);

    await social.act({ kind: 'accept-invite', inviteId: INVITE });
    expect(account.calls.at(-1)?.path).toBe(`/v1/party/invites/${INVITE}/accept`);
    await social.act({ kind: 'remove-friend', playerId: B });
    expect(account.calls.at(-1)?.path).toBe(`/v1/friends/${B}/remove`);
    await social.act({ kind: 'make-leader', playerId: B });
    expect(account.calls.at(-1)).toMatchObject({ path: '/v1/party/leader', body: { playerId: B } });

    account.answer = { status: 409, body: { error: { code: 'party_full', message: 'Your party is full.' } } };
    expect(await social.act({ kind: 'invite', playerId: B })).toEqual({
      ok: false,
      error: 'Your party is full.',
    });
    account.answer = null;
    expect((await social.act({ kind: 'leave-party' })).ok).toBe(false);
  });

  it('refuses malformed actions without calling the api', async () => {
    const { account, social } = setup();
    expect((await social.act({ kind: 'invite', playerId: '../../v1/auth/sign-out' })).ok).toBe(false);
    expect((await social.act({ kind: 'nope' } as never)).ok).toBe(false);
    expect(account.calls).toEqual([]);
  });

  it('searches by name from three characters', async () => {
    const { account, social } = setup();
    expect(await social.search('ab')).toMatchObject({ ok: false });
    expect(account.calls).toEqual([]);
    account.answer = { status: 200, body: { players: [{ id: B, name: 'Pilot B', relation: 'none' }] } };
    expect(await social.search('Pilot B')).toEqual({
      ok: true,
      players: [{ id: B, name: 'Pilot B', relation: 'none' }],
    });
    expect(account.calls.at(-1)?.path).toBe('/v1/players?name=Pilot%20B');
  });

  describe('party chat', () => {
    const PARTY = '44444444-4444-4444-8444-444444444444';
    const OTHER_PARTY = '55555555-5555-4555-8555-555555555555';
    const inParty = (id = PARTY) =>
      socialState({ party: { id, leaderId: A, groupId: id, members: [], invited: [] } });
    const line = (n: number, from = B): ChatMessage => ({
      id: `line-${n}`,
      from: { id: from, name: from === A ? 'PilotA' : 'PilotB' },
      text: `message ${n}`,
      at: `2026-11-27T12:00:0${n}.000Z`,
    });

    it('takes the history from pushes and adds lines as they come, once each', () => {
      const { sockets, social } = setup();
      social.start();
      sockets[0]?.accept();
      sockets[0]?.push(inParty(), [line(1), line(2)]);
      expect(social.view.chat.map((l) => l.id)).toEqual(['line-1', 'line-2']);

      sockets[0]?.line(PARTY, line(3));
      sockets[0]?.line(PARTY, line(3));
      // Another party's line (just left it) is ignored.
      sockets[0]?.line(OTHER_PARTY, line(4));
      expect(social.view.chat.map((l) => l.id)).toEqual(['line-1', 'line-2', 'line-3']);

      // A push without history keeps the lines; leaving the party drops them.
      sockets[0]?.push(inParty());
      expect(social.view.chat).toHaveLength(3);
      sockets[0]?.push(socialState());
      expect(social.view.chat).toEqual([]);
      // A new party starts from its own history.
      sockets[0]?.push(inParty(OTHER_PARTY), [line(5)]);
      expect(social.view.chat.map((l) => l.id)).toEqual(['line-5']);
    });

    it('sends a message and shows it at once; its relay does not repeat it', async () => {
      const { account, sockets, social } = setup();
      social.start();
      sockets[0]?.accept();
      sockets[0]?.push(inParty(), []);
      const mine = line(6, A);
      account.answer = { status: 200, body: { message: mine } };
      expect(await social.act({ kind: 'chat', text: 'message 6' })).toEqual({ ok: true });
      expect(account.calls.at(-1)).toEqual({
        method: 'POST',
        path: '/v1/party/chat',
        body: { text: 'message 6' },
      });
      sockets[0]?.line(PARTY, mine);
      expect(social.view.chat.map((l) => l.id)).toEqual(['line-6']);

      account.answer = {
        status: 429,
        body: {
          error: { code: 'rate_limited', message: 'You are sending messages too fast. Wait a moment.' },
        },
      };
      expect(await social.act({ kind: 'chat', text: 'again' })).toEqual({
        ok: false,
        error: 'You are sending messages too fast. Wait a moment.',
      });
      const calls = account.calls.length;
      expect((await social.act({ kind: 'chat', text: '   ' })).ok).toBe(false);
      expect((await social.act({ kind: 'chat', text: 'x'.repeat(201) })).ok).toBe(false);
      expect(account.calls).toHaveLength(calls);
    });
  });

  it('fetches the state again when the EA account gets linked', async () => {
    const { account, sockets, social } = setup();
    social.start();
    sockets[0]?.accept();
    sockets[0]?.push(socialState({ me: { id: A, name: null } }));
    account.answer = { status: 200, body: socialState() };
    account.set({
      kind: 'signed-in',
      accountId: A,
      email: 'a@example.test',
      offline: false,
      eaName: 'PilotA',
      eaKnown: true,
    });
    await vi.waitFor(() => expect(social.view.state?.me.name).toBe('PilotA'));
    expect(account.calls.at(-1)).toEqual({ method: 'GET', path: '/v1/social', body: undefined });
  });
});
