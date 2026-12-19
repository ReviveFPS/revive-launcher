import type { EALinkResult } from '../shared/api';
import type { EAAppFailure, EAAppResult } from './eaapp';

/**
 * Linking the EA account from the launcher, before the game first starts: the EA app gives the
 * signed-in EA account and an auth code (eaapp.ts), the api a one-time launch code for this Revive account, and
 * the gateway checks the auth code with EA (Stryder) and links the two (POST /revive/ea_link). The auth code goes
 * to the gateway only, whose address is fixed at build time, and is never logged or kept.
 *
 * If this fails, nothing is lost: pressing Play still links the account through the game, as before.
 */

export interface EALinkDeps {
  /** The gateway's address, fixed at build time (vite.main.config.mts). */
  gatewayUrl: string;
  readEAApp: () => Promise<EAAppResult>;
  launchCode: () => Promise<{ ok: true; code: string } | { ok: false; error: string }>;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const EA_APP_MESSAGES: Record<EAAppFailure, string> = {
  not_running: 'The EA app is not running. Open the EA app and sign in, then try again.',
  not_signed_in:
    'The EA app is not signed in. Sign in to the EA app with the account that owns Titanfall 2, then try again.',
  refused:
    'Revive could not read your EA account from the EA app. Press Play instead: the game links your EA account when it starts.',
  timeout:
    'The EA app did not answer. Make sure it is open and signed in, then try again, or press Play: the game links your EA account when it starts.',
};

/** The launcher's own words for the gateway's reasons; its message is the fallback. */
const GATEWAY_MESSAGES: Record<string, string> = {
  ea_not_owned: 'This EA account does not own Titanfall 2, or cannot play it online.',
  ea_invalid_token: 'The EA app’s sign-in did not work. Sign out of the EA app and in again, then try again.',
  ea_unavailable: 'EA’s servers did not answer. Try again in a few minutes.',
  invalid_code: 'That took too long. Try again.',
  ea_linked_elsewhere:
    'This EA account is linked to a different Revive account. Sign in to that Revive account instead.',
  account_linked_elsewhere:
    'Your Revive account is linked to a different EA account. Sign in to the EA app with that account.',
  account_disabled: 'Your Revive account cannot play right now.',
  unavailable: 'Revive accounts cannot be checked right now. Try again in a few minutes.',
  REVIVE_TOO_MANY_LOGINS: 'Too many tries from your connection. Wait a minute, then try again.',
};

const UNREACHABLE = 'Could not reach Revive. Check your connection and try again.';

/** The gateway's answer: {success, result, name} or {success: false, reason, error}. */
interface GatewayAnswer {
  success?: unknown;
  name?: unknown;
  reason?: unknown;
  error?: { enum?: unknown; msg?: unknown };
}

export async function linkEAAccount(deps: EALinkDeps): Promise<EALinkResult> {
  const ea = await deps.readEAApp();
  if (!ea.ok) return { ok: false, reason: ea.reason, error: EA_APP_MESSAGES[ea.reason] };

  const launch = await deps.launchCode();
  if (!launch.ok) return { ok: false, reason: 'launch_code', error: launch.error };

  const fetchImpl = deps.fetch ?? fetch;
  let status: number;
  let body: GatewayAnswer | null;
  try {
    const response = await fetchImpl(`${deps.gatewayUrl}/revive/ea_link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ uid: ea.userId, token: ea.authCode, link: launch.code }),
      signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
      redirect: 'error',
    });
    status = response.status;
    try {
      body = (await response.json()) as GatewayAnswer | null;
    } catch {
      body = null;
    }
  } catch {
    return { ok: false, reason: 'unreachable', error: UNREACHABLE };
  }

  if (status === 200 && body?.success === true) {
    const name = typeof body.name === 'string' && body.name ? body.name : ea.persona;
    return { ok: true, name };
  }
  const reason =
    typeof body?.reason === 'string'
      ? body.reason
      : typeof body?.error?.enum === 'string'
        ? body.error.enum
        : `http_${status}`;
  const fallback =
    typeof body?.error?.msg === 'string' ? body.error.msg : 'Your EA account could not be linked. Try again.';
  return { ok: false, reason, error: GATEWAY_MESSAGES[reason] ?? fallback };
}
