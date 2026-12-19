import { describe, expect, it, vi } from 'vitest';
import type { EAAppResult } from '../src/main/eaapp';
import { linkEAAccount, type EALinkDeps } from '../src/main/ealink';

const EA: EAAppResult = { ok: true, userId: '1000000000001', persona: 'PilotOne', authCode: 'ea-secret' };

function deps(
  answer: (body: unknown) => { status: number; body?: unknown } | Error,
  overrides: Partial<EALinkDeps> = {},
) {
  const calls: { url: string; body: unknown }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ url: String(url), body });
    const res = answer(body);
    if (res instanceof Error) throw res;
    return new Response(res.body === undefined ? '' : JSON.stringify(res.body), { status: res.status });
  });
  const d: EALinkDeps = {
    gatewayUrl: 'https://gateway.test',
    readEAApp: async () => EA,
    launchCode: async () => ({ ok: true, code: 'rvl_launch' }),
    fetch: fetchImpl as unknown as typeof fetch,
    ...overrides,
  };
  return { d, calls };
}

describe('linking the EA account from the launcher', () => {
  it('sends the EA app’s account and auth code with a launch code to the gateway', async () => {
    const { d, calls } = deps(() => ({
      status: 200,
      body: { success: true, result: 'linked', name: 'PilotOne' },
    }));
    expect(await linkEAAccount(d)).toEqual({ ok: true, name: 'PilotOne' });
    expect(calls).toEqual([
      {
        url: 'https://gateway.test/revive/ea_link',
        body: { uid: '1000000000001', token: 'ea-secret', link: 'rvl_launch' },
      },
    ]);
  });

  it('uses the EA app’s name when EA gave none', async () => {
    const { d } = deps(() => ({ status: 200, body: { success: true, result: 'confirmed', name: '' } }));
    expect(await linkEAAccount(d)).toEqual({ ok: true, name: 'PilotOne' });
  });

  it('explains EA app problems without calling Revive', async () => {
    for (const reason of ['not_running', 'not_signed_in', 'refused', 'timeout'] as const) {
      const launchCode = vi.fn();
      const { d, calls } = deps(() => ({ status: 500 }), {
        readEAApp: async () => ({ ok: false, reason }),
        launchCode,
      });
      const result = await linkEAAccount(d);
      expect(result).toMatchObject({ ok: false, reason });
      expect(result.ok ? '' : result.error).toMatch(/EA app/);
      expect(launchCode).not.toHaveBeenCalled();
      expect(calls).toHaveLength(0);
    }
  });

  it('passes on a launch code failure', async () => {
    const { d, calls } = deps(() => ({ status: 500 }), {
      launchCode: async () => ({ ok: false, error: 'Your sign-in has ended. Sign in again.' }),
    });
    expect(await linkEAAccount(d)).toEqual({
      ok: false,
      reason: 'launch_code',
      error: 'Your sign-in has ended. Sign in again.',
    });
    expect(calls).toHaveLength(0);
  });

  it('puts the gateway’s refusals in the launcher’s words', async () => {
    const refuse = (reason: string, status = 403) =>
      deps(() => ({
        status,
        body: { success: false, reason, error: { enum: 'REVIVE_ACCOUNT', msg: 'gateway words' } },
      })).d;
    expect(await linkEAAccount(refuse('ea_not_owned'))).toMatchObject({
      ok: false,
      reason: 'ea_not_owned',
      error: expect.stringMatching(/does not own Titanfall 2/),
    });
    expect(await linkEAAccount(refuse('ea_linked_elsewhere'))).toMatchObject({
      error: expect.stringMatching(/different Revive account/),
    });
    // A reason the launcher does not know yet: the gateway's sentence.
    expect(await linkEAAccount(refuse('something_new'))).toMatchObject({
      reason: 'something_new',
      error: 'gateway words',
    });
    // The login limit answers without a reason, with its own code.
    const limited = deps(() => ({
      status: 429,
      body: { success: false, error: { enum: 'REVIVE_TOO_MANY_LOGINS', msg: 'restart the game' } },
    })).d;
    expect(await linkEAAccount(limited)).toMatchObject({
      reason: 'REVIVE_TOO_MANY_LOGINS',
      error: expect.stringMatching(/Wait a minute/),
    });
  });

  it('says when the gateway cannot be reached', async () => {
    const { d } = deps(() => new TypeError('fetch failed'));
    expect(await linkEAAccount(d)).toMatchObject({ ok: false, reason: 'unreachable' });
  });
});
