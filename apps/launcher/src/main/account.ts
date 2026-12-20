import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import type { AccountResult, AccountState } from '../shared/api';

// The Revive account: sign-in by a code sent by email, then a session token that only this process
// holds. The token is kept on disk encrypted with Electron's safeStorage (Windows DPAPI: only this Windows user can
// read it). The api address is fixed at build time, never taken from input, because the token is sent to it.

/** Electron's safeStorage, or a stand-in in tests. */
export interface SecretBox {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface AccountManagerOptions {
  apiUrl: string;
  /** Where the encrypted session is kept (userData/session.bin). */
  file: string;
  box: SecretBox;
  /** Sent with each sign-in, shown later in a list of sessions ("Revive launcher 0.1.4"). */
  clientName: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

interface Stored {
  token: string;
  accountId: string;
  email: string;
}

const UNREACHABLE = 'Could not reach Revive. Check your connection and try again.';
const EMAIL_MAX = 254;

export interface ApiAnswer {
  status: number;
  body: unknown;
}

export const UNREACHABLE_MESSAGE = UNREACHABLE;

/** The player-facing sentence in an api error body ({"error": {"code", "message", "details"}}). */
export function errorMessage(body: unknown, fallback: string): string {
  const error = (body as { error?: { message?: unknown; details?: { message?: unknown }[] } })?.error;
  const detail = error?.details?.[0]?.message;
  if (typeof detail === 'string' && detail.length < 200 && !detail.startsWith('Invalid')) return detail;
  return typeof error?.message === 'string' ? error.message : fallback;
}

export class AccountManager extends EventEmitter<{ state: [AccountState] }> {
  private current: AccountState = { kind: 'checking' };
  private stored: Stored | null = null;
  /** The linked EA name from the last /v1/me (kept in memory only). */
  private eaName: string | null = null;
  /** True once /v1/me answered in this run: only then does a null eaName mean "not linked". */
  private eaKnown = false;
  /** When the EA loadouts were last copied; undefined while unknown or not offered. */
  private loadoutsSyncedAt: string | null | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: AccountManagerOptions) {
    super();
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  get state(): AccountState {
    return this.current;
  }

  /** Loads the saved session and confirms it with the api in the background. */
  async start(): Promise<void> {
    this.stored = await this.load();
    if (!this.stored) {
      this.set({ kind: 'signed-out' });
      return;
    }
    // Shown as signed in right away; only an answer from the api that the session is gone signs out.
    this.set({
      kind: 'signed-in',
      accountId: this.stored.accountId,
      email: this.stored.email,
      offline: false,
      eaName: null,
      eaKnown: false,
    });
    await this.confirm();
  }

  /** Asks the api whether the session still works (at start, and when the player retries after being offline). */
  async confirm(): Promise<void> {
    const stored = this.stored;
    if (!stored) return;
    const answer = await this.call('GET', '/v1/me', undefined, stored.token);
    if (this.stored !== stored) return;
    if (answer?.status === 200) {
      const body = answer.body as {
        account?: { email?: unknown };
        ea?: { name?: unknown; loadoutsSyncedAt?: unknown } | null;
      };
      const account = body.account;
      // A link whose EA name Stryder did not give still counts as linked.
      this.eaName = body.ea ? (typeof body.ea.name === 'string' && body.ea.name) || 'Linked' : null;
      this.eaKnown = true;
      const synced = body.ea?.loadoutsSyncedAt;
      this.loadoutsSyncedAt = typeof synced === 'string' || synced === null ? synced : undefined;
      const email = typeof account?.email === 'string' ? account.email : stored.email;
      if (email !== stored.email) await this.save({ ...stored, email });
      this.set({
        kind: 'signed-in',
        accountId: stored.accountId,
        email,
        offline: false,
        eaName: this.eaName,
        eaKnown: true,
        loadoutsSyncedAt: this.loadoutsSyncedAt,
      });
    } else if (answer?.status === 401) {
      await this.clear();
    } else {
      this.set({
        kind: 'signed-in',
        accountId: stored.accountId,
        email: stored.email,
        offline: true,
        eaName: this.eaName,
        eaKnown: this.eaKnown,
        loadoutsSyncedAt: this.loadoutsSyncedAt,
      });
    }
  }

  async requestCode(email: unknown): Promise<AccountResult> {
    if (typeof email !== 'string' || email.trim().length === 0 || email.length > EMAIL_MAX) {
      return { ok: false, error: 'Enter your email address.' };
    }
    const answer = await this.call('POST', '/v1/auth/code', { email: email.trim() });
    if (!answer) return { ok: false, error: UNREACHABLE };
    if (answer.status === 202) return { ok: true };
    return { ok: false, error: errorMessage(answer.body, 'The code could not be sent. Try again.') };
  }

  async signIn(email: unknown, code: unknown): Promise<AccountResult> {
    if (
      typeof email !== 'string' ||
      email.length > EMAIL_MAX ||
      typeof code !== 'string' ||
      code.length > 20
    ) {
      return { ok: false, error: 'Enter the six-digit code from the email.' };
    }
    const answer = await this.call('POST', '/v1/auth/session', {
      email: email.trim(),
      code,
      client: 'launcher',
      clientName: this.options.clientName,
    });
    if (!answer) return { ok: false, error: UNREACHABLE };
    const body = answer.body as { token?: unknown; account?: { id?: unknown; email?: unknown } };
    if (
      answer.status !== 201 ||
      typeof body.token !== 'string' ||
      typeof body.account?.id !== 'string' ||
      typeof body.account.email !== 'string'
    ) {
      return { ok: false, error: errorMessage(answer.body, 'Sign-in failed. Try again.') };
    }
    const stored = { token: body.token, accountId: body.account.id, email: body.account.email };
    await this.save(stored);
    this.eaName = null;
    this.eaKnown = false;
    this.loadoutsSyncedAt = undefined;
    this.set({
      kind: 'signed-in',
      accountId: stored.accountId,
      email: stored.email,
      offline: false,
      eaName: null,
      eaKnown: false,
    });
    // The account may already have a linked EA account (signed in before on another PC).
    void this.confirm();
    return { ok: true };
  }

  /**
   * Signing out of this launcher always works, even offline (the session then simply expires on the server). Signing
   * out everywhere needs the api: when it cannot be reached, nothing changes and the player is told.
   */
  async signOut(everywhere: boolean): Promise<AccountResult> {
    const stored = this.stored;
    if (!stored) return { ok: true };
    const answer = await this.call('POST', '/v1/auth/sign-out', { everywhere }, stored.token);
    if (everywhere && answer?.status !== 204 && answer?.status !== 401) {
      return { ok: false, error: answer ? 'Signing out everywhere failed. Try again.' : UNREACHABLE };
    }
    await this.clear();
    return { ok: true };
  }

  /**
   * A one-time launch code for the game, asked for right before each game start. A rejected session signs out,
   * so the player sees the sign-in screen instead of a game that the gateway would refuse.
   */
  async launchCode(): Promise<{ ok: true; code: string } | { ok: false; error: string }> {
    const stored = this.stored;
    if (!stored) return { ok: false, error: 'Sign in first.' };
    const answer = await this.call('POST', '/v1/ea/launch-code', undefined, stored.token);
    if (!answer) return { ok: false, error: UNREACHABLE };
    const code = (answer.body as { code?: unknown } | null)?.code;
    if (answer.status === 201 && typeof code === 'string') return { ok: true, code };
    if (answer.status === 401) {
      await this.clear();
      return { ok: false, error: 'Your sign-in has ended. Sign in again.' };
    }
    return { ok: false, error: errorMessage(answer.body, 'The game could not be started. Try again.') };
  }

  /**
   * A call with the session (friends and parties). Null when the api could not be reached; a rejected session
   * signs out.
   */
  async authorized(method: 'GET' | 'POST', path: string, body?: object): Promise<ApiAnswer | null> {
    const stored = this.stored;
    if (!stored) return { status: 401, body: null };
    const answer = await this.call(method, path, body, stored.token);
    if (answer?.status === 401 && this.stored === stored) await this.clear();
    return answer;
  }

  /** The session token for the live connection (the WebSocket's Authorization header); it stays in this process. */
  liveToken(): string | null {
    return this.stored?.token ?? null;
  }

  private set(state: AccountState) {
    this.current = state;
    this.emit('state', state);
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    body?: object,
    token?: string,
  ): Promise<ApiAnswer | null> {
    try {
      const response = await this.fetchImpl(`${this.options.apiUrl}${path}`, {
        method,
        headers: {
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
      const text = await response.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      return { status: response.status, body: parsed };
    } catch {
      return null;
    }
  }

  private async load(): Promise<Stored | null> {
    try {
      if (!this.options.box.isEncryptionAvailable()) return null;
      const raw = await fs.readFile(this.options.file);
      const parsed = JSON.parse(this.options.box.decryptString(raw)) as Partial<Stored>;
      if (
        typeof parsed.token === 'string' &&
        typeof parsed.accountId === 'string' &&
        typeof parsed.email === 'string'
      ) {
        return { token: parsed.token, accountId: parsed.accountId, email: parsed.email };
      }
    } catch {
      // Missing, unreadable (another Windows user's file) or damaged: sign in again.
    }
    return null;
  }

  /** Without encryption (never on Windows), the session lives only until the launcher quits. */
  private async save(stored: Stored): Promise<void> {
    this.stored = stored;
    if (!this.options.box.isEncryptionAvailable()) return;
    const tmp = `${this.options.file}.tmp`;
    await fs.writeFile(tmp, this.options.box.encryptString(JSON.stringify(stored)));
    await fs.rename(tmp, this.options.file);
  }

  private async clear(): Promise<void> {
    this.stored = null;
    this.eaName = null;
    this.eaKnown = false;
    this.loadoutsSyncedAt = undefined;
    await fs.rm(this.options.file, { force: true });
    this.set({ kind: 'signed-out' });
  }
}
