import { EventEmitter } from 'node:events';
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GameLink,
  LINK_VERSION,
  type GameLinkOptions,
  type GameLinkSocial,
  type GameStats,
} from '../src/main/gamelink';
import type { AccountResult, Friend, Party, SocialAction, SocialView } from '../src/shared/api';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

function view(name: string): SocialView {
  return {
    connection: 'live',
    state: {
      me: { id: A, name },
      party: null,
      invites: [],
      friends: [],
      requests: { incoming: [], outgoing: [] },
      limits: { partySize: 6 },
    },
    chat: [],
    queue: null,
    online: null,
    steam: null,
  };
}

class FakeSocial extends EventEmitter implements GameLinkSocial {
  view = view('PilotA');
  act = vi.fn(async (_action: SocialAction): Promise<AccountResult> => ({ ok: true }));
  set(next: SocialView) {
    this.view = next;
    this.emit('view', next);
  }
}

/** A stand-in for the game's side of the pipe. */
class FakeGame {
  readonly messages: { type: string; [key: string]: unknown }[] = [];
  closed = false;
  private buffer = '';
  private waiters: (() => void)[] = [];

  constructor(readonly socket: net.Socket) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      for (let end = this.buffer.indexOf('\n'); end >= 0; end = this.buffer.indexOf('\n')) {
        this.messages.push(JSON.parse(this.buffer.slice(0, end)));
        this.buffer = this.buffer.slice(end + 1);
      }
      this.wake();
    });
    socket.on('close', () => {
      this.closed = true;
      this.wake();
    });
    socket.on('error', () => {});
  }

  static connect(pipe: string): Promise<FakeGame> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(pipe, () => resolve(new FakeGame(socket)));
      socket.once('error', reject);
    });
  }

  send(message: object | string) {
    this.socket.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`);
  }

  private wake() {
    for (const waiter of this.waiters.splice(0)) waiter();
  }

  async until(test: () => boolean, timeoutMs = 2000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!test()) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timed out; got ${JSON.stringify(this.messages)}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}

const links: GameLink[] = [];
const games: FakeGame[] = [];

async function setup(options: GameLinkOptions = {}) {
  const social = new FakeSocial();
  const link = new GameLink(social, options);
  links.push(link);
  const env = await link.open();
  const connect = async () => {
    const game = await FakeGame.connect(env.RV_PIPE!);
    games.push(game);
    return game;
  };
  return { social, link, env, connect };
}

afterEach(() => {
  for (const game of games.splice(0)) game.socket.destroy();
  for (const link of links.splice(0)) link.close();
});

describe('GameLink', () => {
  it('gives the game a random pipe and key, and sends nothing before the key', async () => {
    const { env, connect } = await setup();
    expect(env.RV_PIPE).toMatch(/revivefps-[0-9a-f]{32}/);
    expect(env.RV_PIPE_KEY).toMatch(/^[0-9a-f]{64}$/);
    const other = await setup();
    expect(other.env.RV_PIPE).not.toBe(env.RV_PIPE);

    const stranger = await connect();
    stranger.send({ type: 'hello', key: 'f'.repeat(64), version: LINK_VERSION });
    await stranger.until(() => stranger.closed);
    expect(stranger.messages).toEqual([]);
  });

  it('sends the social state on hello and after every change', async () => {
    const { social, env, link, connect } = await setup();
    const game = await connect();
    game.send({ type: 'hello', key: env.RV_PIPE_KEY, version: LINK_VERSION });
    await game.until(() => game.messages.length === 1);
    expect(game.messages[0]).toMatchObject({
      type: 'social',
      connection: 'live',
      state: { me: { name: 'PilotA' } },
    });
    expect(link.connected).toBe(true);

    social.set(view('Renamed'));
    await game.until(() => game.messages.length === 2);
    expect(game.messages[1]).toMatchObject({ type: 'social', state: { me: { name: 'Renamed' } } });
  });

  it('runs the actions the game may take and answers each by id', async () => {
    const { social, env, connect } = await setup();
    const game = await connect();
    game.send({ type: 'hello', key: env.RV_PIPE_KEY, version: LINK_VERSION });
    await game.until(() => game.messages.length === 1);

    game.send({ type: 'action', id: 1, action: { kind: 'invite', playerId: B } });
    await game.until(() => game.messages.some((m) => m.type === 'result' && m.id === 1));
    expect(social.act).toHaveBeenCalledWith({ kind: 'invite', playerId: B });
    expect(game.messages.find((m) => m.id === 1)).toEqual({ type: 'result', id: 1, ok: true });

    social.act.mockResolvedValueOnce({ ok: false, error: 'Your party is full.' });
    game.send({ type: 'action', id: 2, action: { kind: 'invite', playerId: B } });
    await game.until(() => game.messages.some((m) => m.id === 2));
    expect(game.messages.find((m) => m.id === 2)).toEqual({
      type: 'result',
      id: 2,
      ok: false,
      error: 'Your party is full.',
    });

    // A friend request from the party row is allowed; removing friends is for the launcher only.
    game.send({ type: 'action', id: 3, action: { kind: 'remove-friend', playerId: B } });
    await game.until(() => game.messages.some((m) => m.id === 3));
    expect(game.messages.find((m) => m.id === 3)).toMatchObject({ ok: false });
    expect(social.act).toHaveBeenCalledTimes(2);
    game.send({ type: 'action', id: 4, action: { kind: 'add-friend', playerId: B } });
    await game.until(() => game.messages.some((m) => m.id === 4));
    expect(social.act).toHaveBeenLastCalledWith({ kind: 'add-friend', playerId: B });

    // Find Game: the leader's search and cancel go through (the api checks who may).
    game.send({ type: 'action', id: 5, action: { kind: 'queue-search', modes: ['aitdm', 'lts'] } });
    await game.until(() => game.messages.some((m) => m.id === 5));
    expect(social.act).toHaveBeenLastCalledWith({ kind: 'queue-search', modes: ['aitdm', 'lts'] });
    game.send({ type: 'action', id: 6, action: { kind: 'queue-cancel' } });
    await game.until(() => game.messages.some((m) => m.id === 6));
    expect(social.act).toHaveBeenLastCalledWith({ kind: 'queue-cancel' });
  });

  it('passes the queue and Players Online to the game with the rest of the view', async () => {
    const { social, env, connect } = await setup();
    const queue = {
      offered: [{ id: 'aitdm', name: 'Attrition', capacity: 12 }],
      search: null,
      lastEnded: null,
    };
    social.view = { ...view('PilotA'), queue, online: 5 };
    const game = await connect();
    game.send({ type: 'hello', key: env.RV_PIPE_KEY, version: LINK_VERSION });
    await game.until(() => game.messages.length === 1);
    expect(game.messages[0]).toMatchObject({ type: 'social', queue, online: 5 });
    social.set({ ...social.view, online: 6 });
    await game.until(() => game.messages.length === 2);
    expect(game.messages[1]).toMatchObject({ type: 'social', queue, online: 6 });
  });

  it('sends made-up stats only when asked to', async () => {
    const plain = await setup();
    const game = await plain.connect();
    game.send({ type: 'hello', key: plain.env.RV_PIPE_KEY, version: LINK_VERSION });
    await game.until(() => game.messages.length === 1);
    expect(game.messages[0]).not.toHaveProperty('stats');

    const faked = await setup({ fakeStats: true });
    const other = await faked.connect();
    other.send({ type: 'hello', key: faked.env.RV_PIPE_KEY, version: LINK_VERSION });
    await other.until(() => other.messages.length === 1);
    const { windows, allTime } = other.messages[0]!.stats as GameStats;
    expect(allTime).toEqual({ pilotKills: 9120, deaths: 6080 });
    expect(windows.map((w) => w.games)).toEqual([1, 10, 100, 1000]);
    // The game draws at most 20 points.
    for (const { graph } of windows) expect(graph?.length ?? 0).toBeLessThanOrEqual(20);
    expect(windows[1]).toMatchObject({ pilotKills: 120, deaths: 68, titanKills: 24, wins: 6, losses: 4 });
    expect(windows[2]).toMatchObject({ titanKills: 231, wins: 57, losses: 43 });
    // The last game is the newest of the last ten.
    const { pilotKills, deaths, titanKills, wins, losses } = windows[0]!;
    expect(windows[1]!.graph!.at(-1)).toMatchObject({ pilotKills, deaths, titanKills, wins, losses });
  });

  it('plays a search through its stages for testing, without the api', async () => {
    const { social, env, connect } = await setup({ fakeQueue: true });
    const game = await connect();
    game.send({ type: 'hello', key: env.RV_PIPE_KEY, version: LINK_VERSION });
    await game.until(() => game.messages.length === 1);
    expect(game.messages[0]).toMatchObject({
      queue: { offered: [{ id: 'aitdm' }, { id: 'ttdm' }, { id: 'lts' }], search: null },
      online: 42,
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      game.send({ type: 'action', id: 1, action: { kind: 'queue-search', modes: ['lts', 'nope'] } });
      await vi.waitFor(() => expect(game.messages.some((m) => m.id === 1)).toBe(true));
      expect(game.messages.find((m) => m.id === 1)).toMatchObject({ ok: true });
      const searching = game.messages.filter((m) => m.type === 'social').at(-1);
      expect(searching).toMatchObject({
        queue: { search: { stage: 'searching', modes: ['lts'], leaderId: A } },
      });

      const before = game.messages.length;
      vi.advanceTimersByTime(5000);
      await vi.waitFor(() => expect(game.messages.length).toBeGreaterThan(before));
      expect(game.messages.at(-1)).toMatchObject({ queue: { search: { stage: 'starting' } } });

      game.send({ type: 'action', id: 2, action: { kind: 'queue-cancel' } });
      await vi.waitFor(() => expect(game.messages.some((m) => m.id === 2)).toBe(true));
      const cancelled = game.messages.filter((m) => m.type === 'social').at(-1);
      expect(cancelled).toMatchObject({ queue: { search: null, lastEnded: { reason: 'cancelled' } } });
      // Nothing reached the api.
      expect(social.act).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('adds made-up friends for testing, in every state, after the real ones', async () => {
    const social = new FakeSocial();
    social.view = {
      ...view('PilotA'),
      state: {
        ...view('PilotA').state!,
        friends: [
          {
            id: B,
            name: 'RealFriend',
            since: new Date(0).toISOString(),
            presence: { status: 'online', server: null },
            inParty: false,
            invited: false,
          },
        ],
      },
    };
    const link = new GameLink(social, { fakeFriends: 40 });
    links.push(link);
    const env = await link.open();
    const game = await FakeGame.connect(env.RV_PIPE!);
    games.push(game);
    game.send({ type: 'hello', key: env.RV_PIPE_KEY, version: LINK_VERSION });
    await game.until(() => game.messages.length === 1);
    const friends = (game.messages[0]!.state as { friends: Friend[] }).friends;
    expect(friends).toHaveLength(41);
    expect(friends[0]!.name).toBe('RealFriend');
    const fakes = friends.slice(1);
    expect(new Set(fakes.map((f) => f.presence.status))).toEqual(
      new Set(['on_server', 'in_game', 'online', 'offline']),
    );
    expect(fakes.some((f) => f.inOtherParty)).toBe(true);
    expect(fakes.some((f) => f.invited)).toBe(true);
    expect(fakes.some((f) => f.inParty)).toBe(true);
    // The launcher's own state is untouched.
    expect(social.view.state!.friends).toHaveLength(1);
  });

  it('puts the game in a made-up party when asked to (testing aid)', async () => {
    const social = new FakeSocial();
    const link = new GameLink(social, { fakeParty: 2 });
    links.push(link);
    const env = await link.open();
    const game = await FakeGame.connect(env.RV_PIPE!);
    games.push(game);
    game.send({ type: 'hello', key: env.RV_PIPE_KEY, version: LINK_VERSION });
    await game.until(() => game.messages.length === 1);
    const party = (game.messages[0]!.state as { party: Party }).party;
    expect(party.leaderId).toBe(A);
    expect(party.members.map((m) => m.name)).toEqual(['PilotA', 'Fake_Ace01', 'Fake_Blitz02']);
    // The launcher's own state is untouched.
    expect(social.view.state!.party).toBeNull();
  });

  it('reports whether the game is in multiplayer, and not after it goes', async () => {
    const changes: boolean[] = [];
    const { env, link, connect } = await setup({ onPlaying: (playing) => changes.push(playing) });
    expect(link.isOpen).toBe(true);
    const game = await connect();
    game.send({ type: 'hello', key: env.RV_PIPE_KEY, version: LINK_VERSION });
    await game.until(() => game.messages.length === 1);
    expect(link.playing).toBe(false);

    game.send({ type: 'status', playing: true });
    game.send({ type: 'status', playing: 'yes' }); // ignored
    await vi.waitFor(() => expect(link.playing).toBe(true));
    game.socket.destroy();
    await vi.waitFor(() => expect(link.playing).toBe(false));
    expect(changes).toEqual([true, false]);
  });

  it('counts a game from before link version 2 as playing once it connects', async () => {
    const { env, link, connect } = await setup();
    const game = await connect();
    game.send({ type: 'hello', key: env.RV_PIPE_KEY, version: 1 });
    await game.until(() => game.messages.length === 1);
    expect(link.playing).toBe(true);
    link.close();
    expect(link.playing).toBe(false);
    expect(link.isOpen).toBe(false);
  });

  it('brings the launcher forward on the page the game asks for, at most once a second', async () => {
    const pages: string[] = [];
    const { env, connect } = await setup({ onShow: (page) => pages.push(page) });
    const game = await connect();
    game.send({ type: 'show', page: 'party' }); // before hello: dropped with the connection
    await game.until(() => game.closed);
    const second = await connect();
    second.send({ type: 'hello', key: env.RV_PIPE_KEY, version: LINK_VERSION });
    await second.until(() => second.messages.length === 1);
    second.send({ type: 'show', page: 'party' });
    second.send({ type: 'show', page: 'party' });
    second.send({ type: 'show', page: 'settings' });
    await vi.waitFor(() => expect(pages).toEqual(['party']));
  });

  it('drops a game that sends something that is not JSON', async () => {
    const { env, connect } = await setup();
    const game = await connect();
    game.send({ type: 'hello', key: env.RV_PIPE_KEY, version: LINK_VERSION });
    await game.until(() => game.messages.length === 1);
    game.send('not json');
    await game.until(() => game.closed);
  });

  it('lets a restarted game take over, and closes everything on close', async () => {
    const { env, link, connect } = await setup();
    const first = await connect();
    first.send({ type: 'hello', key: env.RV_PIPE_KEY, version: LINK_VERSION });
    await first.until(() => first.messages.length === 1);
    const second = await connect();
    second.send({ type: 'hello', key: env.RV_PIPE_KEY, version: LINK_VERSION });
    await second.until(() => second.messages.length === 1);
    await first.until(() => first.closed);

    link.close();
    await second.until(() => second.closed);
    expect(link.connected).toBe(false);
    await expect(FakeGame.connect(env.RV_PIPE!)).rejects.toThrow();
  });
});
