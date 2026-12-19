// Squirrel.Windows updates through Electron's autoUpdater, from Revive's own feed. Squirrel never reads that feed:
// the update source (launcherfeed.ts) checks the signed release, downloads and checks the package, and gives Squirrel
// a local folder holding only that package.
import type { UpdateStatus } from '../shared/api';

export const CHECK_INTERVAL_MS = 60 * 60 * 1000;
export const CHECK_TIMEOUT_MS = 60 * 1000;
export const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;

/** The parts of Electron's app and autoUpdater the manager uses (injected so it can be tested). */
export interface UpdaterApp {
  isPackaged: boolean;
  getVersion(): string;
  once(event: 'before-quit', listener: () => void): unknown;
  removeListener(event: 'before-quit', listener: () => void): unknown;
}

export interface UpdaterNative {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown;
  setFeedURL(options: { url: string }): void;
  checkForUpdates(): unknown;
  quitAndInstall(): void;
}

export interface Logger {
  log(...args: unknown[]): void;
  warn(...args: unknown[]): void;
}

/** Where verified updates come from (LauncherFeed in launcherfeed.ts). */
export interface UpdateSource {
  /**
   * Checks the signed release. When it is newer than `currentVersion`, downloads and checks its package and returns
   * `{ kind: 'ready', dir }`, a local folder to hand Squirrel; `onDownloading` is called when a download starts.
   */
  prepare(
    currentVersion: string,
    onDownloading: () => void,
  ): Promise<{ kind: 'current'; version: string } | { kind: 'ready'; version: string; dir: string }>;
  /** Drops the downloaded package (Squirrel keeps its own copy once it reports the update downloaded). */
  clear(): Promise<void>;
}

export interface UpdateManagerOptions {
  app: UpdaterApp;
  autoUpdater: UpdaterNative;
  /** The feed folder URL, for the log. Empty: updates are not set up in this build. */
  feedUrl: string;
  source: UpdateSource;
  platform?: string;
  argv?: string[];
  logger?: Logger;
  onStatus?: (status: UpdateStatus) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => NodeJS.Timeout;
  clearTimer?: (timer: NodeJS.Timeout | undefined) => void;
  setRecurring?: (fn: () => void, ms: number) => NodeJS.Timeout;
  clearRecurring?: (timer: NodeJS.Timeout | undefined) => void;
}

export interface UpdateManager {
  check(): Promise<UpdateStatus>;
  restart(): void;
  start(): void;
  dispose(): void;
  getStatus(): UpdateStatus;
}

function errorMessage(error: unknown, legacyMessage?: string): string {
  return (
    (error as Error)?.message ||
    legacyMessage ||
    (typeof error === 'string' && error) ||
    'Unknown updater error'
  );
}

export function createUpdateManager(options: UpdateManagerOptions): UpdateManager {
  const {
    app,
    autoUpdater,
    feedUrl,
    source,
    platform = process.platform,
    argv = process.argv,
    logger = console,
    onStatus = () => {},
    now = Date.now,
    setTimer = setTimeout,
    clearTimer = (t) => clearTimeout(t),
    setRecurring = setInterval,
    clearRecurring = (t) => clearInterval(t),
  } = options;

  const supported = app.isPackaged && platform === 'win32' && feedUrl !== '';
  const unavailableMessage = !app.isPackaged
    ? 'Automatic updates work in the installed launcher.'
    : feedUrl === ''
      ? 'Automatic updates are not set up in this build yet.'
      : 'Automatic updates need Windows.';

  let status: UpdateStatus = {
    phase: supported ? 'idle' : 'unavailable',
    currentVersion: app.getVersion(),
    updateAvailable: false,
    releaseName: '',
    checkedAt: null,
    message: supported ? '' : unavailableMessage,
    error: '',
    errorDetails: '',
    revision: 0,
  };

  type Pending = {
    resolve: (s: UpdateStatus) => void;
    reject: (e: Error) => void;
    promise: Promise<UpdateStatus>;
  };
  let pending: Pending | undefined;
  let timer: NodeJS.Timeout | undefined;
  let interval: NodeJS.Timeout | undefined;
  let startupTimer: NodeJS.Timeout | undefined;
  let nativeRunning = false;
  let nativePhase: 'checking' | 'downloading' = 'checking';
  let generation = 0;
  let started = false;
  let disposed = false;

  const snapshot = (): UpdateStatus => ({ ...status });

  function publish(update: Partial<UpdateStatus>) {
    status = { ...status, ...update, revision: status.revision + 1 };
    try {
      onStatus(snapshot());
    } catch (error) {
      logger.warn('[Updates] Could not publish status:', errorMessage(error));
    }
  }

  function settle(error?: Error) {
    clearTimer(timer);
    timer = undefined;
    const request = pending;
    pending = undefined;
    if (error) request?.reject(error);
    else request?.resolve(snapshot());
  }

  function fail(error: unknown, legacyMessage?: string) {
    const details = errorMessage(error, legacyMessage);
    nativeRunning = false;
    logger.warn('[Updates] Failed:', details);
    publish({
      phase: status.updateAvailable ? 'ready' : 'error',
      error: 'The update check failed. Try again later.',
      errorDetails: details,
    });
    settle(new Error(details));
  }

  function armTimeout() {
    clearTimer(timer);
    const downloading = nativePhase === 'downloading';
    timer = setTimer(
      () => {
        const message = `The update ${downloading ? 'download' : 'check'} timed out. Try again later.`;
        logger.warn('[Updates]', message);
        publish({ phase: 'error', error: message, errorDetails: '' });
        // Electron cannot cancel a running native request: release waiting callers, and let a retry
        // join the running request instead of starting a second download.
        settle(new Error(message));
      },
      downloading ? DOWNLOAD_TIMEOUT_MS : CHECK_TIMEOUT_MS,
    );
    timer?.unref?.();
  }

  function downloading() {
    nativePhase = 'downloading';
    logger.log('[Updates] Downloading update');
    publish({ phase: 'downloading', error: '', errorDetails: '' });
    if (pending) armTimeout();
  }

  const listeners: Record<string, (...args: unknown[]) => void> = {
    'update-available': () => {
      // After the source's own download Squirrel only copies the checked package from the local folder.
      if (!nativeRunning || nativePhase === 'downloading') return;
      downloading();
    },
    'update-not-available': () => {
      if (!nativeRunning || status.updateAvailable) return;
      nativeRunning = false;
      logger.log('[Updates] Up to date');
      publish({ phase: 'up-to-date', checkedAt: now(), error: '', errorDetails: '' });
      settle();
    },
    'update-downloaded': (_event: unknown, _notes: unknown, releaseName: unknown) => {
      nativeRunning = false;
      logger.log('[Updates] Ready to install:', releaseName);
      source
        .clear()
        .catch((error: unknown) =>
          logger.warn('[Updates] Could not remove the downloaded package:', errorMessage(error)),
        );
      publish({
        phase: 'ready',
        updateAvailable: true,
        releaseName: String(releaseName ?? ''),
        checkedAt: now(),
        error: '',
        errorDetails: '',
      });
      settle();
    },
    error: (error: unknown, message: unknown) =>
      fail(error, typeof message === 'string' ? message : undefined),
  };
  if (supported) for (const [event, listener] of Object.entries(listeners)) autoUpdater.on(event, listener);

  function check(): Promise<UpdateStatus> {
    if (disposed)
      return Promise.reject(new Error('The updater has stopped. Restart the launcher to check for updates.'));
    if (!supported || status.updateAvailable) return Promise.resolve(snapshot());
    if (pending) return pending.promise;
    let resolve!: (s: UpdateStatus) => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<UpdateStatus>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    pending = { resolve, reject, promise };
    if (!nativeRunning) nativePhase = 'checking';
    publish({ phase: nativeRunning ? nativePhase : 'checking', error: '', errorDetails: '' });
    armTimeout();
    if (nativeRunning) return promise;
    nativeRunning = true;
    void run(++generation);
    return promise;
  }

  /** One check: the signed release first, then Squirrel on the local folder the source prepared. */
  async function run(id: number) {
    const current = () => !disposed && id === generation && nativeRunning;
    logger.log('[Updates] Checking:', feedUrl);
    try {
      const prepared = await source.prepare(app.getVersion(), () => {
        if (current()) downloading();
      });
      if (!current()) return;
      if (prepared.kind === 'current') {
        nativeRunning = false;
        logger.log('[Updates] Up to date; the signed release is', prepared.version);
        publish({ phase: 'up-to-date', checkedAt: now(), error: '', errorDetails: '' });
        settle();
        return;
      }
      logger.log('[Updates] Release', prepared.version, 'checked out; installing it from', prepared.dir);
      autoUpdater.setFeedURL({ url: prepared.dir });
      const operation = autoUpdater.checkForUpdates() as Promise<unknown> | undefined;
      // Windows returns a promise; other implementations may return nothing.
      if (operation && typeof operation.then === 'function') {
        await operation;
        if (current()) fail(new Error('The updater finished without reporting a result.'));
      }
    } catch (error) {
      if (current()) fail(error);
    }
  }

  function restart() {
    if (!status.updateAvailable) throw new Error('Download an update before restarting to install it.');
    autoUpdater.quitAndInstall();
  }

  function start() {
    if (started || disposed || !supported) return;
    started = true;
    const backgroundCheck = () => void check().catch(() => {});
    // Squirrel holds an installation lock briefly on the first launch after installing.
    if (argv.includes('--squirrel-firstrun')) startupTimer = setTimer(backgroundCheck, 10000);
    else backgroundCheck();
    interval = setRecurring(backgroundCheck, CHECK_INTERVAL_MS);
    interval?.unref?.();
    app.once('before-quit', dispose);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimer(startupTimer);
    clearRecurring(interval);
    settle(new Error('The launcher is shutting down.'));
    if (supported)
      for (const [event, listener] of Object.entries(listeners)) autoUpdater.removeListener(event, listener);
    app.removeListener('before-quit', dispose);
  }

  return { check, restart, start, dispose, getStatus: snapshot };
}
