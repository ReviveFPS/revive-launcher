import { EventEmitter } from 'node:events';
import type { ClientUpdate, GameInstall, InstallOutcome, LauncherState } from '../shared/api';
import {
  bundleInfo,
  loadBundle,
  type Bundle,
  type BundleFile,
  type BundleManifest,
  type ClientSource,
} from './bundle';
import type { Download } from './clientfeed';
import type { GrantResult } from './folderaccess';
import { pathKey } from './installs';
import { EA_OFFER_ID, type GameMonitor } from './launch';
import { eaProfileDir, filesToCopy, getClientStatus, installClient, profileDir } from './profile';
import type { SettingsStore } from './settings';

/** What the controller needs from ClientFeed (clientfeed.ts). */
export interface ClientFeedLike {
  latest(timeoutMs?: number): Promise<BundleManifest>;
  saved(): Promise<BundleManifest | null>;
  download(
    manifest: BundleManifest,
    files: readonly BundleFile[],
    onProgress: (done: number, total: number) => void,
  ): Promise<Download>;
}

export interface ControllerDeps {
  appVersion: string;
  bundleDir: string;
  settings: SettingsStore;
  monitor: GameMonitor;
  detectInstalls: () => Promise<GameInstall[]>;
  isGameDir: (dir: string) => Promise<boolean>;
  isGameRunning: () => Promise<boolean>;
  /**
   * Whether this Windows account can change files in the game folder, and asking Windows to allow it (folderaccess.ts).
   * Absent in tests of other parts: the folder counts as writable.
   */
  folderAccess?: {
    canWrite: (dir: string) => Promise<boolean>;
    grant: (dir: string) => Promise<GrantResult>;
  };
  /**
   * A one-time Revive launch code for the game (the gateway links the EA login to the Revive account with it).
   * Absent in tests of other parts.
   */
  launchCode?: () => Promise<{ ok: true; code: string } | { ok: false; error: string }>;
  /**
   * Whether the player has agreed to the EA token check: their Revive account has a linked EA account (linked in the
   * launcher, or through the game's question before). The game then signs in without asking. Absent: it asks.
   */
  tokenConsent?: () => boolean;
  /** Opens the game's link to the launcher (gamelink.ts) and returns its environment variables. */
  gameLink?: () => Promise<Record<string, string>>;
  /**
   * Revive client releases (clientfeed.ts). A launcher built with its own client (client/ staged for a local test)
   * installs that one instead and never asks the feed.
   */
  feed?: ClientFeedLike;
  /** How often to look for a new client release; the check also runs at start and when the game exits. */
  checkIntervalMs?: number;
}

const HOUR_MS = 60 * 60 * 1000;
/**
 * Play asks the feed first, so a release from the last hour installs before the game starts. Without an answer in
 * this time the game starts on the client it has (the gateway still refuses clients below its minimum).
 */
const PLAY_CHECK_TIMEOUT_MS = 5000;
/** Download progress reaches the window at most this often. */
const PROGRESS_EVERY_MS = 200;
const OFFLINE_MESSAGE =
  'Revive could not reach its update server. Check your internet connection and try again.';

const IDLE: ClientUpdate = { phase: 'idle', done: 0, total: 0, error: null, checkedAt: null };

/** Owns the launcher's state and every action that changes it. The window only renders `state`. */
export class LauncherController extends EventEmitter<{ state: [LauncherState] }> {
  /** A client built into this launcher (local test builds). */
  private bundle: Bundle | null = null;
  /** The client the game folder should have: the feed's latest release, or the built-in one. */
  private target: BundleManifest | null = null;
  private current: LauncherState;
  private syncing: Promise<void> | null = null;
  /** Play was pressed and the game is not started yet (the feed check runs first): a second press does nothing. */
  private launching = false;
  private timer: NodeJS.Timeout | null = null;
  private lastProgressAt = 0;
  /**
   * The last install failed because Windows refused a write. Kept apart from the check in refresh, which only tries the
   * game folder itself: a folder inside it (R2Revive) can be the one refused.
   */
  private installDenied = false;

  constructor(private readonly deps: ControllerDeps) {
    super();
    this.current = {
      appVersion: deps.appVersion,
      installs: [],
      install: null,
      bundle: null,
      client: { kind: 'no-install' },
      clientUpdate: IDLE,
      mode: 'revive',
      eaAvailable: false,
      game: deps.monitor.state,
      busy: null,
      needsFolderAccess: false,
      lastError: null,
    };
    deps.monitor.on('state', (game) => {
      this.patch({ game });
      // An update found while the game ran installs once it has closed.
      if (game.kind === 'exited') void this.syncClient();
    });
  }

  /**
   * Where Play goes from now on: Revive's servers or EA's (the switch above Play). Only the launcher switches modes:
   * the game starts in one and stays in it until it is closed.
   */
  async setMode(mode: unknown): Promise<LauncherState> {
    if (mode !== 'revive' && mode !== 'ea') return this.current;
    await this.deps.settings.update({ mode });
    return this.patch({ mode });
  }

  get state(): LauncherState {
    return this.current;
  }

  private patch(update: Partial<LauncherState>): LauncherState {
    this.current = { ...this.current, ...update };
    this.emit('state', this.current);
    return this.current;
  }

  private patchUpdate(update: Partial<ClientUpdate>) {
    this.patch({ clientUpdate: { ...this.current.clientUpdate, ...update } });
  }

  /** What getClientStatus compares the game folder with. */
  private targetSource(): ClientSource | null {
    if (this.bundle) return this.bundle;
    return this.target ? { manifest: this.target, pathOf: () => '' } : null;
  }

  private setTarget(manifest: BundleManifest | null) {
    this.target = manifest;
    this.patch({ bundle: manifest ? bundleInfo(manifest, this.bundle ? 'bundle' : 'feed') : null });
  }

  async init(): Promise<LauncherState> {
    try {
      this.bundle = await loadBundle(this.deps.bundleDir);
    } catch (error) {
      this.patch({ lastError: `The launcher's client files are unreadable: ${(error as Error).message}` });
    }
    if (this.bundle) this.setTarget(this.bundle.manifest);
    else if (this.deps.feed) this.setTarget(await this.deps.feed.saved());
    // The mode is read once; after that only setMode changes it. (A refresh that re-read it could put back the mode
    // from before a switch, when the background check after the game exits overlapped the switch, and Play waits for
    // that check.)
    const { mode } = await this.deps.settings.load();
    this.patch({ mode: mode === 'ea' ? 'ea' : 'revive' });
    await this.refresh();
    if (!this.bundle && this.deps.feed) {
      this.timer = setInterval(() => void this.syncClient(), this.deps.checkIntervalMs ?? HOUR_MS);
      this.timer.unref();
    }
    void this.syncClient();
    return this.current;
  }

  /** Stops the periodic check (tests, quitting). */
  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Re-detects installs and re-reads the client status. */
  async refresh(): Promise<LauncherState> {
    const detected = await this.deps.detectInstalls();
    const settings = await this.deps.settings.load();
    let install: GameInstall | null = null;
    const installs = [...detected];

    if (settings.gameDir && (await this.deps.isGameDir(settings.gameDir))) {
      install = detected.find((i) => pathKey(i.dir) === pathKey(settings.gameDir!)) ?? null;
      if (!install) {
        install = { dir: settings.gameDir, source: 'manual' };
        installs.push(install);
      }
    } else if (detected.length === 1) {
      install = detected[0]!;
      await this.deps.settings.update({ gameDir: install.dir });
    }

    const client = await getClientStatus(install?.dir ?? null, this.targetSource());
    // Only asked while there is something to install, so a locked folder shows Allow access before Install fails.
    const willInstall =
      client.kind === 'not-installed' ||
      client.kind === 'foreign' ||
      client.kind === 'outdated' ||
      client.kind === 'damaged';
    const needsFolderAccess =
      !!install && willInstall && (this.installDenied || !(await this.canWrite(install.dir)));
    return this.patch({
      installs,
      install,
      client,
      needsFolderAccess,
      eaAvailable: !!this.target?.eaProfile,
    });
  }

  private canWrite(dir: string): Promise<boolean> {
    return this.deps.folderAccess?.canWrite(dir) ?? Promise.resolve(true);
  }

  /**
   * Asks the feed for the latest client release and, when the game folder's client differs and the game is closed,
   * updates it. A first install waits for the player (installClient). Runs at start, every hour, after the game exits,
   * from Settings and when Play is pressed; overlapping calls share one run. `timeoutMs`: how long to wait for the feed.
   */
  syncClient(timeoutMs?: number): Promise<void> {
    if (this.syncing) return this.syncing;
    this.syncing = (async () => {
      try {
        if (!this.bundle && this.deps.feed) {
          this.patchUpdate({ phase: 'checking', error: null });
          try {
            this.setTarget(await this.deps.feed.latest(timeoutMs));
            this.patchUpdate({ phase: 'idle', checkedAt: Date.now() });
          } catch (error) {
            // Without the feed the last release it gave stays the target; only say so when that matters.
            this.patchUpdate({
              phase: this.target ? 'idle' : 'error',
              error: this.target ? null : `${OFFLINE_MESSAGE} (${(error as Error).message})`,
            });
          }
        }
        await this.refresh();
        const { client, game, busy, install, needsFolderAccess } = this.current;
        const gameActive = game.kind === 'starting' || game.kind === 'running';
        // A locked folder waits for the player's Allow access instead of failing again every hour.
        const updatable = client.kind === 'outdated' || client.kind === 'damaged';
        if (install && !busy && !gameActive && !needsFolderAccess && updatable) {
          await this.installClient(false);
        }
      } finally {
        this.syncing = null;
      }
    })();
    return this.syncing;
  }

  async selectInstall(dir: string): Promise<LauncherState> {
    if (!(await this.deps.isGameDir(dir))) {
      return this.patch({
        lastError: `No Titanfall2.exe in ${dir}. Choose the folder Titanfall 2 is installed in.`,
      });
    }
    await this.deps.settings.update({ gameDir: dir });
    this.installDenied = false;
    this.patch({ lastError: null });
    return this.refresh();
  }

  /**
   * Installs, updates or repairs the client in the selected game folder: from the built-in client, or by downloading
   * from the feed only the files that differ. `allowBackup`: the player agreed to move a foreign R2Revive folder aside.
   */
  async installClient(allowBackup: boolean): Promise<InstallOutcome> {
    const install = this.current.install;
    const target = this.target;
    if (!install || !target) {
      const error = !install ? 'Choose your Titanfall 2 folder first.' : OFFLINE_MESSAGE;
      return { ok: false, error };
    }
    if (this.current.busy) return { ok: false, error: 'An install is already running.' };
    this.patch({ busy: 'installing', lastError: null });
    let outcome: InstallOutcome;
    let download: Download | null = null;
    try {
      let source: ClientSource;
      if (this.bundle) {
        source = this.bundle;
      } else {
        const status = await getClientStatus(install.dir, this.targetSource());
        if (status.kind === 'foreign' && !allowBackup) return { ok: false, needsConsent: true };
        // A foreign folder is moved aside first, so everything is new; otherwise only what differs is fetched.
        const feedSource: ClientSource = { manifest: target, pathOf: () => '' };
        const needed = status.kind === 'foreign' ? target.files : await filesToCopy(install.dir, feedSource);
        if (needed.length > 0) {
          this.patchUpdate({ phase: 'downloading', done: 0, total: 0, error: null });
          download = await this.deps.feed!.download(target, needed, (done, total) =>
            this.progress(done, total),
          );
        }
        source = download?.source ?? feedSource;
      }
      this.patchUpdate({ phase: 'installing', error: null });
      outcome = await installClient(install.dir, source, {
        allowBackup,
        isGameRunning: this.deps.isGameRunning,
      });
    } catch (error) {
      outcome = { ok: false, error: `Updating the Revive client failed: ${(error as Error).message}` };
    } finally {
      await download?.dispose().catch(() => {});
      this.patch({ busy: null });
    }
    this.installDenied = !!outcome.accessDenied;
    this.patchUpdate(
      outcome.error
        ? { phase: 'error', error: outcome.error }
        : { phase: 'idle', error: null, done: 0, total: 0 },
    );
    if (outcome.error) this.patch({ lastError: outcome.error });
    await this.refresh();
    return outcome;
  }

  /**
   * Allow access: lets this Windows account change files in the game folder, after Windows asks the player to confirm,
   * then installs. The EA app's default folder under Program Files is read-only for players; the game needs the same
   * permission to write its logs there.
   */
  async allowFolderAccess(): Promise<InstallOutcome> {
    const install = this.current.install;
    if (!install) return { ok: false, error: 'Choose your Titanfall 2 folder first.' };
    if (this.current.busy) return { ok: false, error: 'An install is already running.' };
    const access = this.deps.folderAccess;
    // Writable by now (allowed by hand) and no install refused since: there is nothing to ask Windows.
    if (access && (this.installDenied || !(await access.canWrite(install.dir)))) {
      this.patch({ busy: 'allowing', lastError: null });
      let result: GrantResult;
      try {
        result = await access.grant(install.dir);
      } catch (error) {
        result = {
          ok: false,
          error: `Changing the folder's permissions failed: ${(error as Error).message}`,
        };
      } finally {
        this.patch({ busy: null });
      }
      if (!result.ok) {
        this.patch({ lastError: result.error });
        return { ok: false, accessDenied: true, error: result.error };
      }
    }
    this.installDenied = false;
    return this.installClient(false);
  }

  private progress(done: number, total: number) {
    const now = Date.now();
    if (done < total && now - this.lastProgressAt < PROGRESS_EVERY_MS) return;
    this.lastProgressAt = now;
    this.patchUpdate({ phase: 'downloading', done, total });
  }

  async launch(): Promise<LauncherState> {
    if (this.launching) return this.current;
    this.launching = true;
    try {
      return await this.launchNow();
    } finally {
      this.launching = false;
    }
  }

  private async launchNow(): Promise<LauncherState> {
    if (!this.current.install || !this.target) {
      return this.patch({ lastError: 'Choose your Titanfall 2 folder first.' });
    }
    // Ask the feed now rather than trust the last hourly check: a release that came out since installs first (syncClient
    // installs it when the game is closed), so nobody starts an old client. Offline, the last known release counts.
    if (!this.bundle && this.deps.feed) await this.syncClient(PLAY_CHECK_TIMEOUT_MS);
    const { install } = this.current;
    if (!install || !this.target) return this.patch({ lastError: 'Choose your Titanfall 2 folder first.' });
    // A known release not installed yet (the sync above was offline, or busy with something else) installs here.
    if (this.current.client.kind === 'outdated' || this.current.client.kind === 'damaged') {
      await this.installClient(false);
    }
    if (this.current.client.kind !== 'current') {
      return this.patch({ lastError: this.current.lastError ?? 'Install the Revive client first.' });
    }
    // EA mode: the EA profile with -vanilla, on EA's official servers. It needs neither the launch code (that is for
    // the Revive gateway) nor the link (friends and party are Revive's).
    const ea = this.current.mode === 'ea';
    if (ea && !this.target.eaProfile) {
      return this.patch({
        lastError: 'This Revive client has no EA mode yet. Switch to Revive, or update the client.',
      });
    }
    try {
      this.patch({ lastError: null });
      const profile = ea ? this.target.eaProfile! : this.target.profile;
      // EA mode, EA app copy: the EA app starts the game itself, the only way EA invites reach the running game (for a
      // game it did not start, "Accept" starts a second copy). That needs Northstar's loader in the game folder.
      if (ea && install.source === 'ea' && this.deps.monitor.canLaunchThroughEaApp(install.dir)) {
        await this.deps.monitor.launchThroughEaApp(profile);
        return this.current;
      }
      let env: Record<string, string> | undefined;
      // Without the loader: connect to the EA app as the game it starts itself, so EA invites at least reach it.
      if (ea && install.source === 'ea') env = { EAConnectionId: EA_OFFER_ID };
      if (this.deps.launchCode && !ea) {
        const launch = await this.deps.launchCode();
        if (!launch.ok) return this.patch({ lastError: launch.error });
        env = { RV_LINK_CODE: launch.code };
      }
      if (this.deps.gameLink && !ea) {
        // Without the link the game still plays; only its friends and party features are missing.
        const link = await this.deps.gameLink().catch(() => null);
        if (link) env = { ...env, ...link };
      }
      const consent = !ea && (this.deps.tokenConsent?.() ?? false);
      await this.deps.monitor.launch(install.dir, profile, env, ea, consent);
    } catch (error) {
      this.patch({ lastError: (error as Error).message });
    }
    return this.current;
  }

  /** The profile folder of the selected install and current mode, for logs. */
  profileDir(): string | null {
    const source = this.targetSource();
    if (!this.current.install || !source) return null;
    if (this.current.mode === 'ea') {
      const ea = eaProfileDir(this.current.install.dir, source);
      if (ea) return ea;
    }
    return profileDir(this.current.install.dir, source);
  }

  /** EA mode's profile folder of the selected install, whatever the current mode; null without an EA mode. */
  eaProfileDir(): string | null {
    const source = this.targetSource();
    return this.current.install && source ? eaProfileDir(this.current.install.dir, source) : null;
  }
}
