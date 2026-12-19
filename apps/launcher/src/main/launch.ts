import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { GameState } from '../shared/api';

/** R2Revive's copy of NorthstarLauncher.exe; it starts the game in its own process. */
export const LAUNCHER_EXE = 'R2ReviveLauncher.exe';

/**
 * Titanfall 2's EA app offer. The EA app starts the game with `EAConnectionId` set to it, and OriginSDK sends it as
 * the ContentId when it connects. Set only when the launcher starts EA mode itself (no Northstar loader in the game
 * folder, see WSOCK_PROXY): it gets EA invites to the game, but not enough on its own: "Accept" still starts a second
 * Titanfall2.exe, because the EA app hands invites only to a game it started (tested 2026-12-12). Only for the EA app
 * copy: the Steam copy's offer is not known yet.
 */
export const EA_OFFER_ID = 'Origin.OFR.50.0001452';

/**
 * Titanfall 2's content id in the EA app. Its launch link takes this id (as `offerIds`); the offer id there fails
 * with EntitlementNotFound and opens the EA app's store page (tested 2026-12-12).
 */
export const EA_CONTENT_ID = '1039093';

/**
 * Northstar's loader in the game folder (R2Revive's primedev/wsockproxy). With `-northstar` on the command line it
 * loads `<profile>\Northstar.dll` into Titanfall2.exe, so the EA app can start R2Revive itself; without the flag it
 * only passes calls on to Windows' wsock32, and plain EA app starts stay vanilla.
 */
export const WSOCK_PROXY = path.join('bin', 'x64_retail', 'wsock32.dll');

/** How long the EA app gets to start the game after its launch link opens. */
export const EA_APP_START_TIMEOUT_MS = 90_000;

/**
 * The player agreed in the launcher that the game sends their EA token to Revive's gateway (they linked their EA
 * account, ealink.ts, or answered the game's question before). R2Revive then signs in at the first start without
 * asking, and without a restart.
 */
export const TOKEN_CONSENT_FLAG = '-rv_token_consent';

/**
 * Command-line arguments for the game. Only fixed flags and the profile name: a gateway address never comes
 * from the command line (03-architecture, Environments), it is set in the profile's configs. `vanilla`: EA mode,
 * Northstar's compatibility mode for EA's official servers. `consent`: TOKEN_CONSENT_FLAG (Revive mode only).
 */
export function buildLaunchArgs(profile: string, vanilla = false, consent = false): string[] {
  return [
    `-profile=${profile}`,
    ...(vanilla ? ['-vanilla'] : []),
    '-novid',
    '-noallocconsole',
    ...(consent && !vanilla ? [TOKEN_CONSENT_FLAG] : []),
  ];
}

/**
 * The EA app's launch link for EA mode: the EA app starts Titanfall2.exe itself with these arguments, and the loader
 * (WSOCK_PROXY) loads R2Revive from the profile. The EA app puts the player's own "Advanced launch options" in front.
 */
export function buildEaAppLaunchUrl(profile: string): string {
  const args = ['-northstar', ...buildLaunchArgs(profile, true)];
  return `origin2://game/launch?offerIds=${EA_CONTENT_ID}&cmdParams=${encodeURIComponent(args.join(' '))}`;
}

export interface GameMonitorDeps {
  /** `env`: extra environment variables for the game only (the Revive launch code). */
  spawn: (exe: string, args: string[], cwd: string, env?: Record<string, string>) => ChildProcess;
  /** Opens a link with the app Windows has for it (the EA app for origin2: links). */
  openUrl: (url: string) => Promise<void>;
  fileExists: (file: string) => boolean;
  isGameRunning: () => Promise<boolean>;
  now: () => number;
  /** How often the process list is read while the EA app starts the game. */
  eaAppPollMs: number;
  /** Extra arguments in Revive mode, never in EA mode: development testing aids only (main.ts). */
  testArgs: string[];
}

const defaultDeps: GameMonitorDeps = {
  spawn: (exe, args, cwd, env) =>
    spawn(exe, args, {
      cwd,
      env: { ...process.env, ...env },
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    }),
  // ShellExecute through url.dll, with no shell in between: the link's & needs no quoting.
  openUrl: (url) =>
    new Promise((resolve, reject) => {
      const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    }),
  fileExists: (file) => existsSync(file),
  isGameRunning: async () => false,
  now: () => Date.now(),
  eaAppPollMs: 1000,
  testArgs: [],
};

/**
 * Starts the game and follows it. A game the launcher started is followed through its process; a game the EA app
 * started for the launcher, or one running when the launcher opens (or started another way), through the process list.
 */
export class GameMonitor extends EventEmitter<{ state: [GameState] }> {
  private current: GameState = { kind: 'idle' };
  private child: ChildProcess | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** When the EA app was asked to start the game (launchThroughEaApp), until the game shows up or the wait ends. */
  private eaAppAskedAt: number | null = null;
  private eaAppTimer: NodeJS.Timeout | null = null;
  private readonly deps: GameMonitorDeps;

  constructor(deps: Partial<GameMonitorDeps> = {}) {
    super();
    this.deps = { ...defaultDeps, ...deps };
  }

  get state(): GameState {
    return this.current;
  }

  private set(state: GameState) {
    this.current = state;
    this.emit('state', state);
  }

  get isActive(): boolean {
    return this.current.kind === 'starting' || this.current.kind === 'running';
  }

  /**
   * `env` reaches only the game: the Revive launch code travels there, never on the logged command line. `vanilla`:
   * EA mode (-vanilla). `consent`: the player agreed to the EA token check in the launcher (buildLaunchArgs).
   */
  async launch(
    gameDir: string,
    profile: string,
    env?: Record<string, string>,
    vanilla = false,
    consent = false,
  ): Promise<void> {
    if (this.isActive || (await this.deps.isGameRunning())) {
      throw new Error('Titanfall 2 is already running.');
    }
    this.set({ kind: 'starting' });
    let child: ChildProcess;
    try {
      child = this.deps.spawn(
        path.join(gameDir, LAUNCHER_EXE),
        [...buildLaunchArgs(profile, vanilla, consent), ...(vanilla ? [] : this.deps.testArgs)],
        gameDir,
        env,
      );
    } catch (error) {
      this.set({ kind: 'error', message: `Could not start the game: ${(error as Error).message}` });
      return;
    }
    this.child = child;
    child.once('spawn', () =>
      this.set({
        kind: 'running',
        external: false,
        startedAt: this.deps.now(),
        mode: vanilla ? 'ea' : 'revive',
      }),
    );
    child.once('error', (error) => {
      this.child = null;
      this.set({ kind: 'error', message: `Could not start the game: ${error.message}` });
    });
    child.once('exit', (code) => {
      this.child = null;
      this.set({ kind: 'exited', code, at: this.deps.now() });
    });
    child.unref();
  }

  /** Whether the EA app can start R2Revive from this game folder: Northstar's loader (WSOCK_PROXY) is there. */
  canLaunchThroughEaApp(gameDir: string): boolean {
    return this.deps.fileExists(path.join(gameDir, WSOCK_PROXY));
  }

  /**
   * EA mode through the EA app: it starts Titanfall2.exe itself, the only way it hands EA invites to the running game
   * (for a game it did not start, "Accept" starts a second copy). There is no child process to follow: the process
   * list tells when the game is up and when it exits.
   */
  async launchThroughEaApp(profile: string): Promise<void> {
    if (this.isActive || (await this.deps.isGameRunning())) {
      throw new Error('Titanfall 2 is already running.');
    }
    this.set({ kind: 'starting' });
    try {
      await this.deps.openUrl(buildEaAppLaunchUrl(profile));
    } catch (error) {
      this.set({
        kind: 'error',
        message: `Could not ask the EA app to start the game: ${(error as Error).message}`,
      });
      return;
    }
    this.eaAppAskedAt = this.deps.now();
    this.eaAppTimer = setInterval(() => void this.poll(), this.deps.eaAppPollMs);
    this.eaAppTimer.unref();
  }

  private stopEaAppWait(): void {
    if (this.eaAppTimer) clearInterval(this.eaAppTimer);
    this.eaAppTimer = null;
    this.eaAppAskedAt = null;
  }

  /** One poll of the process list; only used when the launcher did not start the running game's process itself. */
  async poll(): Promise<void> {
    if (this.child) return;
    const running = await this.deps.isGameRunning();
    if (this.eaAppAskedAt !== null) {
      if (running) {
        this.stopEaAppWait();
        this.set({ kind: 'running', external: false, startedAt: this.deps.now(), mode: 'ea' });
      } else if (this.deps.now() - this.eaAppAskedAt >= EA_APP_START_TIMEOUT_MS) {
        this.stopEaAppWait();
        this.set({
          kind: 'error',
          message: 'The EA app did not start Titanfall 2. Check the EA app window.',
        });
      }
      return;
    }
    if (running && this.current.kind !== 'running') {
      this.set({ kind: 'running', external: true, startedAt: this.deps.now() });
    } else if (!running && this.current.kind === 'running') {
      // A game started outside the launcher, or one the EA app started for it: no child process either way.
      this.set({ kind: 'exited', code: null, at: this.deps.now() });
    }
  }

  startPolling(intervalMs = 5000): void {
    if (this.timer) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), intervalMs);
    this.timer.unref();
  }

  stopPolling(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
