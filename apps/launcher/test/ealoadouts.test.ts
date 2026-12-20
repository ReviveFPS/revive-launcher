import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiAnswer } from '../src/main/account';
import { EALoadouts, LOADOUTS_FILE, RETRY_MS } from '../src/main/ealoadouts';
import type { AccountState } from '../src/shared/api';
import { tempDir } from './helpers';

const SYNCED = '2026-12-20T12:00:00.000Z';
const CAPTURE = { schema: 1, eaUid: '1001', pilotLoadouts: [] };
const error = (status: number, code: string): ApiAnswer => ({
  status,
  body: { error: { code, message: `Message for ${code}.` } },
});

async function setup(options: { synced?: string | null; capture?: string | null } = {}) {
  const dir = await tempDir('loadouts');
  const file = path.join(dir, LOADOUTS_FILE);
  const capture = async (text: string) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  };
  if (options.capture !== null) await capture(options.capture ?? JSON.stringify(CAPTURE));
  const state: Extract<AccountState, { kind: 'signed-in' }> = {
    kind: 'signed-in',
    accountId: 'a1',
    email: 'player@example.com',
    offline: false,
    eaName: 'PilotOne',
    eaKnown: true,
    loadoutsSyncedAt: 'synced' in options ? options.synced : null,
  };
  const calls: { path: string; body: object }[] = [];
  const world = {
    dir,
    file,
    capture,
    state: state as AccountState,
    signedIn: state,
    calls,
    open: false,
    answer: { status: 200, body: { result: 'synced', syncedAt: SYNCED } } as ApiAnswer | null,
  };
  const loadouts = new EALoadouts({
    account: {
      get state() {
        return world.state;
      },
      confirm: async () => {
        state.loadoutsSyncedAt = SYNCED;
      },
      authorized: async (_method, url, body) => {
        calls.push({ path: url, body });
        return world.answer;
      },
    },
    profileDir: () => dir,
    gameOpen: () => world.open,
  });
  return { world, loadouts };
}

describe('EA loadouts', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('copies them by itself once', async () => {
    const { world, loadouts } = await setup();
    await Promise.all([loadouts.check(), loadouts.check()]);
    await loadouts.check();
    expect(world.calls).toEqual([{ path: '/v1/ea/loadouts', body: { first: true, loadouts: CAPTURE } }]);
    expect(loadouts.view).toEqual({ capturedAt: expect.any(Number), syncing: false });
  });

  it.each([
    ['already copied', { synced: SYNCED }],
    ['not offered by the api, or not linked', { synced: undefined }],
    ['no file yet', { capture: null }],
  ])('does nothing by itself: %s', async (_name, options) => {
    const { world, loadouts } = await setup(options);
    await loadouts.check();
    expect(world.calls).toEqual([]);
  });

  it('waits for the game to close, a sign-in and the api', async () => {
    const { world, loadouts } = await setup();
    world.open = true;
    await loadouts.check();
    world.open = false;
    world.state = { kind: 'signed-out' };
    await loadouts.check();
    world.state = { ...world.signedIn, offline: true };
    await loadouts.check();
    expect(world.calls).toEqual([]);
    world.state = world.signedIn;
    await loadouts.check();
    expect(world.calls).toHaveLength(1);
  });

  it('tries again soon while the api still thinks the game is open, or cannot be reached', async () => {
    const { world, loadouts } = await setup();
    world.answer = error(409, 'playing');
    await loadouts.check();
    await loadouts.check();
    expect(world.calls).toHaveLength(1);
    world.answer = null;
    vi.advanceTimersByTime(RETRY_MS);
    await vi.waitFor(() => expect(world.calls).toHaveLength(2));
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    world.answer = { status: 200, body: {} };
    vi.advanceTimersByTime(RETRY_MS);
    await vi.waitFor(() => expect(world.signedIn.loadoutsSyncedAt).toBe(SYNCED));
    expect(world.calls).toHaveLength(3);
    loadouts.close();
  });

  it('does not send a refused file again until the game writes a new one', async () => {
    const { world, loadouts } = await setup();
    world.answer = error(409, 'other_ea_account');
    await loadouts.check();
    await loadouts.check();
    expect(world.calls).toHaveLength(1);
    await fs.utimes(world.file, new Date(), new Date(Date.now() + 60_000));
    await loadouts.check();
    expect(world.calls).toHaveLength(2);
  });

  it('copies again when asked, also after the first time', async () => {
    const { world, loadouts } = await setup({ synced: SYNCED });
    expect(await loadouts.sync()).toEqual({ ok: true });
    expect(world.calls[0]?.body).toEqual({ first: false, loadouts: CAPTURE });
  });

  it('says why it could not', async () => {
    const { world, loadouts } = await setup({ synced: SYNCED });
    world.open = true;
    expect(await loadouts.sync()).toMatchObject({ ok: false, error: expect.stringContaining('Close') });
    world.open = false;
    world.answer = error(409, 'playing');
    expect(await loadouts.sync()).toEqual({ ok: false, error: 'Message for playing.' });
    for (const text of [
      '{"schema":1',
      'null',
      '{}',
      JSON.stringify({ ...CAPTURE, pad: 'x'.repeat(50_000) }),
    ]) {
      await world.capture(text);
      expect(await loadouts.sync()).toMatchObject({ ok: false, error: expect.stringContaining('read') });
    }
    await fs.rm(world.file);
    expect(await loadouts.sync()).toMatchObject({ ok: false, error: expect.stringContaining('EA servers') });
    expect(world.calls).toHaveLength(1);
  });
});
