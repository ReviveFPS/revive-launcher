import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AccountState } from '../src/shared/api';
import { AccountManager, type SecretBox } from '../src/main/account';
import { tempDir } from './helpers';

const API = 'https://api.example.test';
const TOKEN = `rv_${'t'.repeat(43)}`;
const ACCOUNT = { id: '6f1c2c86-4d0e-4a43-9f66-2f4b2f6f0b11', email: 'player@example.com' };

/** Reversible stand-in for DPAPI that marks its output, so tests can tell the file is not plain text. */
const box: SecretBox = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from(`enc:${Buffer.from(plain).toString('base64')}`),
  decryptString: (encrypted) => {
    const text = encrypted.toString();
    if (!text.startsWith('enc:')) throw new Error('not ours');
    return Buffer.from(text.slice(4), 'base64').toString();
  },
};

interface Call {
  method: string;
  path: string;
  body: unknown;
  authorization: string | null;
}

/** A fake api: `routes` answers by "METHOD /path"; a missing route throws like an unreachable server. */
function fakeApi(routes: Record<string, (call: Call) => { status: number; body?: unknown }>) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url);
    const headers = new Headers(init?.headers);
    const call: Call = {
      method: init?.method ?? 'GET',
      path: pathname,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      authorization: headers.get('authorization'),
    };
    calls.push(call);
    const route = routes[`${call.method} ${pathname}`];
    if (!route) throw new TypeError('fetch failed');
    const answer = route(call);
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
      status: answer.status,
    });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

async function manager(routes: Parameters<typeof fakeApi>[0], file?: string) {
  const dir = await tempDir('account');
  const api = fakeApi(routes);
  const account = new AccountManager({
    apiUrl: API,
    file: file ?? path.join(dir, 'session.bin'),
    box,
    clientName: 'Revive launcher test',
    fetch: api.fetchImpl,
  });
  const states: AccountState[] = [];
  account.on('state', (s) => states.push(s));
  return { account, api, states, file: file ?? path.join(dir, 'session.bin') };
}

const signedInRoutes = {
  'POST /v1/auth/code': () => ({ status: 202, body: { ok: true } }),
  'POST /v1/auth/session': () => ({
    status: 201,
    body: { token: TOKEN, newAccount: true, account: ACCOUNT, session: {} },
  }),
  'GET /v1/me': () => ({ status: 200, body: { account: ACCOUNT } }),
};

describe('AccountManager', () => {
  it('starts signed out without a saved session', async () => {
    const { account } = await manager({});
    await account.start();
    expect(account.state).toEqual({ kind: 'signed-out' });
  });

  it('signs in with a code and keeps the session encrypted on disk', async () => {
    const { account, api, file } = await manager(signedInRoutes);
    await account.start();
    expect(await account.requestCode('  player@example.com ')).toEqual({ ok: true });
    expect(api.calls[0]).toMatchObject({ path: '/v1/auth/code', body: { email: 'player@example.com' } });

    expect(await account.signIn('player@example.com', '123 456')).toEqual({ ok: true });
    expect(api.calls[1]?.body).toMatchObject({
      code: '123 456',
      client: 'launcher',
      clientName: 'Revive launcher test',
    });
    expect(account.state).toEqual({
      kind: 'signed-in',
      accountId: ACCOUNT.id,
      email: ACCOUNT.email,
      offline: false,
      eaName: null,
      eaKnown: false,
    });

    const raw = await fs.readFile(file, 'utf8');
    expect(raw.startsWith('enc:')).toBe(true);
    expect(raw).not.toContain(TOKEN);
  });

  it('restores a saved session and sends its token to the api only', async () => {
    const first = await manager(signedInRoutes);
    await first.account.start();
    await first.account.signIn('player@example.com', '123456');

    const second = await manager(signedInRoutes, first.file);
    await second.account.start();
    expect(second.account.state).toMatchObject({ kind: 'signed-in', email: ACCOUNT.email, offline: false });
    expect(second.api.calls).toEqual([
      { method: 'GET', path: '/v1/me', body: undefined, authorization: `Bearer ${TOKEN}` },
    ]);
  });

  it('keeps the session when the api cannot be reached, and drops it when the api rejects it', async () => {
    const first = await manager(signedInRoutes);
    await first.account.start();
    await first.account.signIn('player@example.com', '123456');

    const offline = await manager({}, first.file);
    await offline.account.start();
    expect(offline.account.state).toMatchObject({ kind: 'signed-in', offline: true });

    const rejected = await manager({ 'GET /v1/me': () => ({ status: 401 }) }, first.file);
    await rejected.account.start();
    expect(rejected.account.state).toEqual({ kind: 'signed-out' });
    await expect(fs.stat(first.file)).rejects.toThrow();
  });

  it('shows the api error sentence for a wrong code and stays signed out', async () => {
    const { account } = await manager({
      'POST /v1/auth/session': () => ({
        status: 400,
        body: { error: { code: 'invalid_code', message: 'That code is not right, or it has expired.' } },
      }),
    });
    await account.start();
    expect(await account.signIn('player@example.com', '000000')).toEqual({
      ok: false,
      error: 'That code is not right, or it has expired.',
    });
    expect(account.state).toEqual({ kind: 'signed-out' });
  });

  it('uses the field message for a refused email address', async () => {
    const { account } = await manager({
      'POST /v1/auth/code': () => ({
        status: 400,
        body: {
          error: {
            code: 'invalid_request',
            message: 'The request is not valid.',
            details: [{ path: '/email', message: 'Enter a valid email address.' }],
          },
        },
      }),
    });
    expect(await account.requestCode('nope')).toEqual({ ok: false, error: 'Enter a valid email address.' });
  });

  it('says so when the api cannot be reached', async () => {
    const { account } = await manager({});
    const result = await account.requestCode('player@example.com');
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Could not reach Revive/);
  });

  it('signs out locally even offline, but not everywhere', async () => {
    const first = await manager(signedInRoutes);
    await first.account.start();
    await first.account.signIn('player@example.com', '123456');

    const offline = await manager({}, first.file);
    await offline.account.start();
    expect((await offline.account.signOut(true)).ok).toBe(false);
    expect(offline.account.state.kind).toBe('signed-in');
    expect(await offline.account.signOut(false)).toEqual({ ok: true });
    expect(offline.account.state).toEqual({ kind: 'signed-out' });
    await expect(fs.stat(first.file)).rejects.toThrow();
  });

  it('signs out everywhere through the api', async () => {
    const { account, api } = await manager({
      ...signedInRoutes,
      'POST /v1/auth/sign-out': () => ({ status: 204 }),
    });
    await account.start();
    await account.signIn('player@example.com', '123456');
    expect(await account.signOut(true)).toEqual({ ok: true });
    expect(api.calls.at(-1)).toMatchObject({
      path: '/v1/auth/sign-out',
      body: { everywhere: true },
      authorization: `Bearer ${TOKEN}`,
    });
    expect(account.state).toEqual({ kind: 'signed-out' });
  });

  it('shows the linked EA account from the api', async () => {
    const first = await manager(signedInRoutes);
    await first.account.start();
    await first.account.signIn('player@example.com', '123456');

    const linked = await manager(
      {
        'GET /v1/me': () => ({
          status: 200,
          body: { account: ACCOUNT, ea: { name: 'PilotOne', linkedAt: '2026-11-26T00:00:00Z' } },
        }),
      },
      first.file,
    );
    await linked.account.start();
    expect(linked.account.state).toMatchObject({ kind: 'signed-in', eaName: 'PilotOne', eaKnown: true });
  });

  it('says "not linked" only once the api has answered', async () => {
    const first = await manager(signedInRoutes);
    await first.account.start();
    await first.account.signIn('player@example.com', '123456');

    // Offline from the start: the link is unknown, not "not linked".
    const offline = await manager({}, first.file);
    await offline.account.start();
    expect(offline.account.state).toMatchObject({ offline: true, eaName: null, eaKnown: false });

    const unlinked = await manager(
      { 'GET /v1/me': () => ({ status: 200, body: { account: ACCOUNT, ea: null } }) },
      first.file,
    );
    await unlinked.account.start();
    expect(unlinked.account.state).toMatchObject({ offline: false, eaName: null, eaKnown: true });
  });

  it('gets a launch code for each game start, and signs out when the session is gone', async () => {
    const first = await manager(signedInRoutes);
    await first.account.start();
    await first.account.signIn('player@example.com', '123456');

    const launching = await manager(
      {
        ...signedInRoutes,
        'POST /v1/ea/launch-code': () => ({ status: 201, body: { code: 'rvl_launch', expiresAt: 'x' } }),
      },
      first.file,
    );
    await launching.account.start();
    expect(await launching.account.launchCode()).toEqual({ ok: true, code: 'rvl_launch' });
    expect(launching.api.calls.at(-1)).toMatchObject({
      method: 'POST',
      path: '/v1/ea/launch-code',
      authorization: `Bearer ${TOKEN}`,
    });

    const offline = await manager(
      { 'GET /v1/me': () => ({ status: 200, body: { account: ACCOUNT } }) },
      first.file,
    );
    await offline.account.start();
    const unreachable = await offline.account.launchCode();
    expect(unreachable.ok).toBe(false);

    const ended = await manager(
      { ...signedInRoutes, 'POST /v1/ea/launch-code': () => ({ status: 401 }) },
      first.file,
    );
    await ended.account.start();
    expect(await ended.account.launchCode()).toEqual({
      ok: false,
      error: 'Your sign-in has ended. Sign in again.',
    });
    expect(ended.account.state).toEqual({ kind: 'signed-out' });
  });

  it('ignores a session file it cannot read', async () => {
    const dir = await tempDir('account-bad');
    const file = path.join(dir, 'session.bin');
    await fs.writeFile(file, 'someone else');
    const { account } = await manager(signedInRoutes, file);
    await account.start();
    expect(account.state).toEqual({ kind: 'signed-out' });
  });
});
