import fs from 'node:fs/promises';
import path from 'node:path';
import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  safeStorage,
  shell,
  Tray,
  utilityProcess,
  type IpcMainInvokeEvent,
} from 'electron';
import started from 'electron-squirrel-startup';
import {
  IPC,
  type AccountState,
  type EALinkResult,
  type GameState,
  type LauncherState,
  type LoadoutSyncView,
  type LogChunk,
  type SocialAction,
  type SocialView,
  type StatsGames,
  type UpdateStatus,
} from './shared/api';
import { AccountManager } from './main/account';
import { fixInstalledAppIcon } from './main/appicon';
import { ClientFeed } from './main/clientfeed';
import { readEAApp } from './main/eaapp';
import { linkEAAccount } from './main/ealink';
import { EALoadouts } from './main/ealoadouts';
import { CLIENT_SIGNING_KEYS } from './main/clientkeys';
import { LauncherController } from './main/controller';
import { canWrite, grantFolderAccess } from './main/folderaccess';
import { detectInstalls, isGameDir } from './main/installs';
import { GameMonitor } from './main/launch';
import { serveLocalNotes } from './main/localnotes';
import { logsDir, readLogChunk } from './main/logs';
import { Minimaps } from './main/minimaps';
import { isGameRunning } from './main/processes';
import { SettingsStore } from './main/settings';
import { asFake, fakeGames, realIdOf } from './main/fakegames';
import { EA_STATS_LOG, EAStats } from './main/stats';
import { GameLink } from './main/gamelink';
import { SocialManager } from './main/social';
import { LauncherFeed } from './main/launcherfeed';
import { LAUNCHER_SIGNING_KEYS } from './main/launcherkeys';
import {
  CHECK_TIMEOUT_MS,
  createUpdateManager,
  DOWNLOAD_TIMEOUT_MS,
  type UpdaterApp,
  type UpdaterNative,
} from './main/updates';

// Testing aid, development only: REVIVE_USER_DATA gives a dev launcher its own folder, so it never touches the
// installed launcher's session (in %APPDATA%\ReviveFPS) and has its own single-instance lock: two can run side by side
// as two players.
if (!app.isPackaged && process.env.REVIVE_USER_DATA) app.setPath('userData', process.env.REVIVE_USER_DATA);

// Squirrel runs the app with --squirrel-* arguments while installing, updating and uninstalling (to create and
// remove shortcuts): quit right away in those runs. One launcher at a time: a second start focuses the open window.
const shouldRun = !started && app.requestSingleInstanceLock();
if (!shouldRun) app.quit();

// Windows shows notifications only for an app with a registered id: installed builds have the one Squirrel's Start
// menu shortcut carries; development runs use electron.exe's path, so notifications show there too.
app.setAppUserModelId(app.isPackaged ? 'com.squirrel.ReviveFPS.ReviveFPS' : process.execPath);

const ALLOWED_EXTERNAL_HOSTS = ['revivefps.com'];

let mainWindow: BrowserWindow | null = null;
// Closing the window hides it in the tray; only Quit (tray menu), a restart to update or Windows shutting down quits.
let quitting = false;
let tray: Tray | null = null;

const bundleDir = app.isPackaged
  ? path.join(process.resourcesPath, 'client')
  : path.join(app.getAppPath(), 'client');
// The app icon (assets/icon.ico, copied to resources by forge.config.mts): the tray shows its 16-32 px images.
const trayIconPath = app.isPackaged
  ? path.join(process.resourcesPath, 'icon.ico')
  : path.join(app.getAppPath(), 'assets', 'icon.ico');
// Testing aid, development only: REVIVE_LOCAL_NOTES=1 shows ../revive-gameclient's r2revive/release-notes.json in the
// game's Release Notes instead of the published one. -allowlocalhttp lets the game's scripts ask this PC for it.
const localNotes = shouldRun && !app.isPackaged && process.env.REVIVE_LOCAL_NOTES === '1';
if (localNotes) {
  serveLocalNotes(path.resolve(app.getAppPath(), '../../../revive-gameclient/r2revive/release-notes.json'));
}
const monitor = new GameMonitor({
  isGameRunning: () => isGameRunning(),
  testArgs: localNotes ? ['-allowlocalhttp'] : [],
});
const controller: LauncherController = new LauncherController({
  appVersion: app.getVersion(),
  bundleDir,
  settings: new SettingsStore(path.join(app.getPath('userData'), 'settings.json')),
  monitor,
  detectInstalls: () => detectInstalls(),
  isGameDir: (dir) => isGameDir(dir),
  isGameRunning: () => isGameRunning(),
  // An EA app copy under Program Files is read-only for players until they allow access (Windows confirms).
  folderAccess: { canWrite, grant: grantFolderAccess },
  // The Revive launch code for each game start; account is set up below, before any launch.
  launchCode: () => account.launchCode(),
  // A linked EA account means the player agreed to the EA token check (in the launcher, or the game's question).
  tokenConsent: () => account.state.kind === 'signed-in' && account.state.eaName !== null,
  // A fresh pipe for each game start; gameLink is set up below, before any launch.
  gameLink: () => gameLink.open(),
  // Client releases from the update server (a launcher built with its own client for a local test ignores it).
  feed: new ClientFeed({
    baseUrl: __REVIVE_CLIENT_FEED__,
    publicKeys: CLIENT_SIGNING_KEYS,
    stateDir: app.getPath('userData'),
  }),
});

function send(
  channel: string,
  value: LauncherState | UpdateStatus | AccountState | SocialView | LoadoutSyncView | string | null,
) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, value);
}

const account = new AccountManager({
  apiUrl: __REVIVE_API_URL__,
  file: path.join(app.getPath('userData'), 'session.bin'),
  box: safeStorage,
  clientName: `Revive launcher ${app.getVersion()}`,
});
account.on('state', (state) => send(IPC.account, state));
// "In game" for friends and the party: a game this launcher started and, in Revive mode, one in multiplayer (the lobby
// or a match, which the game reports over the link). Not a game on its title screen or main menu, nor a Titanfall the
// launcher only sees in the process list (another launcher's on the same PC, or one started by hand).
// Players Online counts more: a game this launcher started in Revive mode, on any menu or on a server.
let gameState: GameState = { kind: 'idle' };
// A first game start links the EA account; ask the api again when the game exits so Settings shows it.
monitor.on('state', (game) => {
  if (game.kind === 'exited') void account.confirm();
  if (game.kind === 'exited' || game.kind === 'error') gameLink.close();
  gameState = game;
  updateGamePresence();
});
function updateGamePresence() {
  const running = gameState.kind === 'running' && !gameState.external;
  const reviveOpen = running && gameState.kind === 'running' && gameState.mode === 'revive';
  social.setGameRunning(running && (gameLink.isOpen ? gameLink.playing : true), reviveOpen);
}

// Linking the EA account from the launcher, before the first game start (ealink.ts). One at a time; a success asks
// the api again, so the corner, Settings and friends show the EA name.
let linking: Promise<EALinkResult> | null = null;
function linkEA(): Promise<EALinkResult> {
  linking ??= linkEAAccount({
    gatewayUrl: __REVIVE_GATEWAY_URL__,
    readEAApp: () => readEAApp(),
    launchCode: () => account.launchCode(),
  })
    .then(async (result) => {
      if (result.ok) await account.confirm();
      return result;
    })
    .finally(() => {
      linking = null;
    });
  return linking;
}

// The player's EA loadouts, copied to Revive once by itself and then with the Play page's button (ealoadouts.ts).
const loadouts = new EALoadouts({
  account,
  profileDir: () => controller.eaProfileDir(),
  gameOpen: () => ['starting', 'running'].includes(controller.state.game.kind),
});
loadouts.on('view', (view) => send(IPC.loadouts, view));
account.on('state', () => void loadouts.check());
controller.on('state', () => void loadouts.check());

// Friends and parties: a live connection to the api while signed in.
const social = new SocialManager({ apiUrl: __REVIVE_API_URL__, account });
social.on('view', (view) => send(IPC.social, view));
// The game's link to the launcher: friends and party in the game's own menus, through this launcher.
// Testing aids, development only: REVIVE_FAKE_FRIENDS=40 adds made-up friends to what the game sees, and
// REVIVE_FAKE_PARTY=2 puts you in a party with that many made-up members (the lobby panel without a second player).
// REVIVE_FAKE_QUEUE=1 gives the game a queue of its own (Find Game and the search screen without the api's queue on).
// REVIVE_FAKE_STATS=1 fills the stats panel of the game's lobby and search screen with made-up stats.
// REVIVE_FAKE_GAMES=100 gives the launcher's Stats page that many games, copied from the real ones (fakegames.ts).
const fakeGameCount = app.isPackaged ? 0 : Number(process.env.REVIVE_FAKE_GAMES) || 0;
const gameLink: GameLink = new GameLink(social, {
  fakeFriends: app.isPackaged ? 0 : Number(process.env.REVIVE_FAKE_FRIENDS) || 0,
  fakeParty: app.isPackaged ? 0 : Number(process.env.REVIVE_FAKE_PARTY) || 0,
  fakeQueue: !app.isPackaged && process.env.REVIVE_FAKE_QUEUE === '1',
  fakeStats: !app.isPackaged && process.env.REVIVE_FAKE_STATS === '1',
  onPlaying: () => updateGamePresence(),
  // The party row in the game opens the Party page here (add friends, see who is there) instead of the EA profile.
  onShow: (page) => {
    showWindow();
    send(IPC.navigate, page);
  },
});
// Notifications on screen; a dropped reference can lose its click handler.
const notifications = new Set<Notification>();
// A party invitation shows in the launcher's banner. When the window is not in front (minimized, in the tray, behind
// another window), Windows shows a notification too, and a minimized launcher flashes in the taskbar until opened.
// Windows holds notifications back while a fullscreen game runs; the game shows invitations itself.
social.on('invite', (invite) => {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (win?.isFocused()) return;
  win?.flashFrame(true);
  if (!Notification.isSupported()) return;
  const note = new Notification({
    title: 'Party invitation',
    body: `${invite.from.name} invited you to their party.`,
    icon: trayIconPath,
  });
  notifications.add(note);
  note.on('click', () => {
    notifications.delete(note);
    showWindow();
    send(IPC.navigate, 'party');
  });
  note.on('close', () => notifications.delete(note));
  note.show();
});

const updates = createUpdateManager({
  app: app as unknown as UpdaterApp,
  autoUpdater: autoUpdater as unknown as UpdaterNative,
  feedUrl: __REVIVE_UPDATE_FEED__,
  // Squirrel installs only a package whose release carries a signature from a key in launcherkeys.ts.
  source: new LauncherFeed({
    baseUrl: __REVIVE_UPDATE_FEED__,
    publicKeys: LAUNCHER_SIGNING_KEYS,
    stateDir: app.getPath('userData'),
    checkTimeoutMs: CHECK_TIMEOUT_MS,
    downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS,
  }),
  onStatus: (status) => send(IPC.updateStatus, status),
});

controller.on('state', (state) => send(IPC.state, state));

// EA-mode games for the Stats page, from the log on this PC (stats.ts). Never uploaded.
const eaStats = new EAStats({
  logFile: () => {
    const dir = controller.eaProfileDir();
    return dir && path.join(dir, EA_STATS_LOG);
  },
  indexFile: path.join(app.getPath('userData'), 'stats-ea-index.json'),
});
// The Stats page's minimap pictures, copied once from the player's game files into the launcher's data folder.
const minimaps = new Minimaps({
  dir: path.join(app.getPath('userData'), 'minimaps'),
  run: (job, onCopied) =>
    new Promise((resolve) => {
      const child = utilityProcess.fork(path.join(__dirname, 'minimapcopy.cjs'), [], {
        serviceName: 'Minimap copy',
      });
      child.on('message', onCopied);
      child.once('exit', () => resolve());
      child.postMessage(job);
    }),
  onCopied: (map) => send(IPC.minimap, map),
});
/** Copies the pictures still missing, once a game folder is known and the game is closed. */
function copyMinimaps({ install, game }: LauncherState) {
  if (install && (game.kind === 'idle' || game.kind === 'exited')) void minimaps.copyFrom(install.dir);
}
controller.on('state', copyMinimaps);

/** How often the EA log is looked at for a game that ended or started (eaStats.poll). */
const STATS_POLL_MS = 5_000;

function isExternalAllowed(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (
      protocol === 'https:' &&
      ALLOWED_EXTERNAL_HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`))
    );
  } catch {
    return false;
  }
}

/** Only the launcher's own window may call the main process. */
function handle<A extends unknown[], R>(channel: string, fn: (...args: A) => Promise<R> | R) {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unknown sender');
    return fn(...(args as A));
  });
}

function registerIpc() {
  handle(IPC.getSocial, () => social.view);
  handle(IPC.searchPlayers, (name: unknown) => social.search(name));
  // SocialManager checks the action's shape and ids before calling the api.
  handle(IPC.socialAction, (action: unknown) => social.act(action as SocialAction));
  handle(IPC.getAccount, () => account.state);
  handle(IPC.requestSignInCode, (email: unknown) => account.requestCode(email));
  handle(IPC.signIn, (email: unknown, code: unknown) => account.signIn(email, code));
  handle(IPC.signOut, (options: unknown) =>
    account.signOut((options as { everywhere?: unknown })?.everywhere === true),
  );
  handle(IPC.linkEA, () => linkEA());
  handle(IPC.getLoadouts, () => loadouts.view);
  handle(IPC.syncLoadouts, () => loadouts.sync());
  handle(IPC.getState, () => controller.state);
  handle(IPC.refresh, () => controller.refresh());
  handle(IPC.selectInstall, (dir: unknown) => {
    if (typeof dir !== 'string' || dir.length > 1024) throw new Error('Bad folder');
    return controller.selectInstall(dir);
  });
  handle(IPC.browseForInstall, async () => {
    if (!mainWindow) return controller.state;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose your Titanfall 2 folder',
      properties: ['openDirectory'],
      defaultPath: controller.state.install?.dir,
    });
    const dir = result.filePaths[0];
    return result.canceled || !dir ? controller.state : controller.selectInstall(dir);
  });
  handle(IPC.installClient, (options: unknown) => {
    const allowBackup = (options as { allowBackup?: unknown })?.allowBackup === true;
    return controller.installClient(allowBackup);
  });
  handle(IPC.allowFolderAccess, () => controller.allowFolderAccess());
  handle(IPC.checkClient, async () => {
    await controller.syncClient();
    return controller.state;
  });
  handle(IPC.setMode, (mode: unknown) => controller.setMode(mode));
  handle(IPC.launchGame, () => controller.launch());
  handle(IPC.readLog, async (file: unknown, offset: unknown): Promise<LogChunk> => {
    const dir = controller.profileDir();
    if (!dir) return { file: null, offset: 0, text: '', reset: true };
    // `file` is only compared with the newest log in the profile's logs folder, never opened directly.
    return readLogChunk(
      dir,
      typeof file === 'string' ? file : null,
      typeof offset === 'number' && offset >= 0 ? offset : 0,
    );
  });
  handle(IPC.openLogsFolder, async () => {
    const dir = controller.profileDir();
    if (!dir) return;
    const logs = logsDir(dir);
    const target = await fs.stat(logs).then(
      () => logs,
      () => dir,
    );
    await shell.openPath(target);
  });
  handle(IPC.getStats, async (): Promise<StatsGames> => {
    // Two EA accounts can share a PC: show the games of the one linked to this Revive account. 'Linked' stands in
    // for a name the api did not send.
    const name = account.state.kind === 'signed-in' ? account.state.eaName : null;
    // While the game is open, the match being played is left out until it ends.
    const game = controller.state.game;
    const { log, games } = await eaStats.list(
      name && name !== 'Linked' ? name : null,
      game.kind === 'running' ? game.startedAt : null,
    );
    if (fakeGameCount > 0) return fakeGames(games, fakeGameCount, log);
    return { ea: games, eaLog: log, revive: [] };
  });
  handle(IPC.getMatch, (id: unknown, focus: unknown) => {
    if (typeof id !== 'string' || id.length > 128) throw new Error('Bad game');
    const who = typeof focus === 'string' && focus.length <= 64 ? focus : undefined;
    const real = fakeGameCount > 0 ? realIdOf(id) : null;
    if (real) return eaStats.report(real, who).then((report) => asFake(report, id));
    return eaStats.report(id, who);
  });
  handle(IPC.getMinimap, (map: unknown) => minimaps.picture(map));
  handle(IPC.getUpdateStatus, () => updates.getStatus());
  handle(IPC.checkForUpdates, () => updates.check().catch(() => updates.getStatus()));
  handle(IPC.restartToUpdate, () => {
    // Squirrel closes the windows before 'before-quit' fires, so let the window close instead of hiding.
    quitting = true;
    try {
      updates.restart();
    } catch (error) {
      quitting = false;
      throw error;
    }
  });
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  tray = new Tray(trayIconPath);
  tray.setToolTip('Revive');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show', click: showWindow },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
  tray.on('click', showWindow);
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1120,
    height: 720,
    minWidth: 920,
    minHeight: 600,
    show: false,
    title: 'Revive',
    backgroundColor: '#060a12',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#060a12', symbolColor: '#f3f7f8', height: 40 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  mainWindow = win;

  win.once('ready-to-show', () => win.show());
  // An invitation's taskbar flash stops once the player looks.
  win.on('focus', () => win.flashFrame(false));
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
  win.on('session-end', () => {
    quitting = true;
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalAllowed(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // The window never leaves the launcher's own page. Reloading it is fine (the dev server reloads after
  // re-optimizing dependencies).
  win.webContents.on('will-navigate', (event, url) => {
    const strip = (u: string) => u.split('#')[0];
    if (strip(url) !== strip(win.webContents.getURL())) event.preventDefault();
  });
  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (_event, input) => {
      if (input.type !== 'keyDown' || input.key !== 'F12') return;
      // DevTools in their own window, so the launcher keeps its size while you work on the CSS.
      if (win.webContents.isDevToolsOpened()) win.webContents.closeDevTools();
      else win.webContents.openDevTools({ mode: 'detach' });
    });
  }

  // Testing aid: REVIVE_SMOKE_PAGE picks the first screen, REVIVE_SMOKE_SCREENSHOT saves a picture and quits.
  const hash = process.env.REVIVE_SMOKE_PAGE ?? '';
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    void win.loadURL(hash ? `${MAIN_WINDOW_VITE_DEV_SERVER_URL}#${hash}` : MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    void win.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`), { hash });
  }

  const screenshot = process.env.REVIVE_SMOKE_SCREENSHOT;
  if (screenshot) {
    // Print what the page reports, so a blank screenshot can be explained from the terminal.
    win.webContents.on('console-message', (event) =>
      console.log(`[renderer ${event.level}] ${event.message}`),
    );
    win.webContents.on('preload-error', (_event, file, error) =>
      console.log(`[preload error] ${file}: ${error}`),
    );
    win.webContents.on('did-fail-load', (_event, code, description, url) =>
      console.log(`[load failed] ${code} ${description} ${url}`),
    );
    win.webContents.on('render-process-gone', (_event, details) =>
      console.log(`[renderer gone] ${details.reason}`),
    );
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const children = await win.webContents
          .executeJavaScript('document.getElementById("root")?.childElementCount ?? -1')
          .catch(() => -1);
        console.log(`[smoke] rendered: ${children > 0}`);
        const image = await win.webContents.capturePage();
        await fs.writeFile(screenshot, image.toPNG());
        app.quit();
      }, 2500);
    });
  }
}

// Starting the launcher again (Start menu, desktop shortcut) shows the running one, also from the tray.
app.on('second-instance', () => showWindow());

app.on('before-quit', () => {
  quitting = true;
  gameLink.close();
  social.stop();
});

if (shouldRun) {
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    registerIpc();
    createWindow();
    createTray();
    // Settings > Installed apps shows Squirrel's app.ico, Electron's icon until replaced (appicon.ts).
    if (app.isPackaged) void fixInstalledAppIcon(process.execPath, trayIconPath).catch(() => false);
    void account.start().then(() => social.start());
    await controller.init();
    monitor.startPolling();
    updates.start();
    // A match that ends while the game stays open shows only in the log: look at it every few seconds and tell the
    // Stats page when a game has ended or a new one started.
    setInterval(() => {
      void eaStats.poll().then(
        (changed) => changed && send(IPC.statsChanged, null),
        () => undefined,
      );
    }, STATS_POLL_MS).unref();
  });
}

app.on('window-all-closed', () => app.quit());
