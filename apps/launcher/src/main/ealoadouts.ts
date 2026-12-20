import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AccountResult, AccountState, LoadoutSyncView } from '../shared/api';
import { errorMessage, UNREACHABLE_MESSAGE, type ApiAnswer } from './account';

// Copies the player's EA loadouts and cosmetics to Revive, one way. Only the game can read them, in EA's lobby: the
// R2Revive.EA mod writes them to a file in the EA profile, and this sends that file to the api. It happens by itself
// once per Revive account (the api remembers that, not this PC), and again when the player presses the button.

/** Where the mod writes it, in EA mode's profile folder. */
export const LOADOUTS_FILE = path.join('save_data', 'R2Revive.EA', 'ea_loadouts.json');
/** A capture is about 12 KB; the api takes 48 KB with the request around it. */
const MAX_BYTES = 40 * 1024;
/** The api may still think the game is open right after it closed, or be out of reach. */
export const RETRY_MS = 15_000;
const MAX_RETRIES = 8;

const NO_FILE =
  'There are no EA loadouts on this PC yet. Start the game once on EA servers and wait a few seconds in the multiplayer lobby, then try again.';
const BAD_FILE =
  'The saved EA loadouts could not be read. Start the game once on EA servers and wait in the multiplayer lobby, then try again.';

export interface EALoadoutsOptions {
  account: {
    readonly state: AccountState;
    confirm(): Promise<void>;
    authorized(method: 'POST', path: string, body: object): Promise<ApiAnswer | null>;
  };
  /** EA mode's profile folder, or null without a game folder. */
  profileDir: () => string | null;
  /** Whether Titanfall 2 is open (either mode): no copying then. */
  gameOpen: () => boolean;
}

export class EALoadouts extends EventEmitter<{ view: [LoadoutSyncView] }> {
  private current: LoadoutSyncView = { capturedAt: null, syncing: false };
  private syncing: Promise<AccountResult> | null = null;
  private retry: NodeJS.Timeout | null = null;
  private retries = 0;
  /** The account and file the api refused for good: the same file is not sent by itself again. */
  private refused = '';

  constructor(private readonly options: EALoadoutsOptions) {
    super();
  }

  get view(): LoadoutSyncView {
    return this.current;
  }

  /** Looks at the file and, for an account that has never had its loadouts copied, sends it. Cheap to call often. */
  async check(): Promise<void> {
    const file = await this.stat();
    this.patch({ capturedAt: file ? file.at : null });
    const { state } = this.options.account;
    if (!file || state.kind !== 'signed-in' || state.offline || state.loadoutsSyncedAt !== null) return;
    if (this.options.gameOpen() || this.syncing || this.retry) return;
    const key = `${state.accountId} ${file.at}`;
    if (key === this.refused) return;

    const answer = await this.run(true);
    if (answer.ok) {
      this.retries = 0;
    } else if (answer.again && this.retries < MAX_RETRIES) {
      this.retries++;
      this.retry = setTimeout(() => {
        this.retry = null;
        void this.check();
      }, RETRY_MS);
      this.retry.unref?.();
    } else {
      this.retries = 0;
      this.refused = key;
    }
  }

  /** The player's button, after they confirmed: replaces their Revive loadouts whatever happened before. */
  async sync(): Promise<AccountResult> {
    if (this.options.gameOpen()) return { ok: false, error: 'Close Titanfall 2 first, then try again.' };
    const { ok, error } = await this.run(false);
    return ok ? { ok } : { ok, error };
  }

  close(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  /** One at a time. `again`: worth trying the same file again later. */
  private async run(first: boolean): Promise<AccountResult & { again?: boolean }> {
    if (this.syncing) {
      await this.syncing;
      if (first) return { ok: true };
    }
    const work = this.send(first).finally(() => {
      this.syncing = null;
      this.patch({ syncing: false });
    });
    this.syncing = work;
    this.patch({ syncing: true });
    return work;
  }

  private async send(first: boolean): Promise<AccountResult & { again?: boolean }> {
    const loadouts = await this.read();
    if (!loadouts.ok) return { ok: false, error: loadouts.error };
    const answer = await this.options.account.authorized('POST', '/v1/ea/loadouts', {
      first,
      loadouts: loadouts.value,
    });
    if (answer?.status === 200) {
      // The account's state then says when, so the Play page shows it and the first copy is not tried again.
      await this.options.account.confirm();
      return { ok: true };
    }
    if (!answer) return { ok: false, error: UNREACHABLE_MESSAGE, again: true };
    const code = (answer.body as { error?: { code?: unknown } } | null)?.error?.code;
    return {
      ok: false,
      error: errorMessage(answer.body, 'Your loadouts could not be copied. Try again later.'),
      again: code === 'playing' || answer.status === 429 || answer.status >= 500,
    };
  }

  private file(): string | null {
    const dir = this.options.profileDir();
    return dir && path.join(dir, LOADOUTS_FILE);
  }

  private async stat(): Promise<{ at: number } | null> {
    const file = this.file();
    if (!file) return null;
    try {
      const stat = await fs.stat(file);
      return stat.isFile() ? { at: Math.round(stat.mtimeMs) } : null;
    } catch {
      return null;
    }
  }

  private async read(): Promise<{ ok: true; value: object } | { ok: false; error: string }> {
    const file = this.file();
    if (!file || !(await this.stat())) return { ok: false, error: NO_FILE };
    try {
      const text = await fs.readFile(file, 'utf8');
      const value = JSON.parse(text) as { schema?: unknown; eaUid?: unknown } | null;
      if (text.length > MAX_BYTES || typeof value?.schema !== 'number' || typeof value.eaUid !== 'string')
        return { ok: false, error: BAD_FILE };
      return { ok: true, value };
    } catch {
      return { ok: false, error: BAD_FILE };
    }
  }

  private patch(change: Partial<LoadoutSyncView>) {
    const next = { ...this.current, ...change };
    if (next.capturedAt === this.current.capturedAt && next.syncing === this.current.syncing) return;
    this.current = next;
    this.emit('view', next);
  }
}
