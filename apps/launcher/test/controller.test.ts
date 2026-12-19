import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BundleFile, BundleManifest } from '../src/main/bundle';
import type { Download } from '../src/main/clientfeed';
import { LauncherController, type ClientFeedLike, type ControllerDeps } from '../src/main/controller';
import type { GrantResult } from '../src/main/folderaccess';
import type { GameMonitor } from '../src/main/launch';
import { SettingsStore } from '../src/main/settings';
import type { GameState } from '../src/shared/api';
import { fakeGameDir, fakeManifest, tempDir, writeFile } from './helpers';

const v1 = {
  'root/R2ReviveLauncher.exe': 'launcher exe',
  'profile/Northstar.dll': 'dll 1',
  'profile/mods/R2Revive.Stats/mod.json': 'stats',
};

/** A feed in memory: the latest release and the content of every file it ever had. */
class FakeFeed implements ClientFeedLike {
  manifest: BundleManifest | null = null;
  offline = false;
  saves: BundleManifest | null = null;
  content = new Map<string, string>();
  downloads: string[][] = [];
  /** The timeout of every latest() call (undefined: the feed's default). */
  timeouts: (number | undefined)[] = [];

  publish(files: Record<string, string>, version: string) {
    this.manifest = fakeManifest(files, version);
    for (const file of this.manifest.files) {
      const key = `${file.target}/${file.path}`;
      this.content.set(file.sha256, files[key as keyof typeof files]!);
    }
  }

  async latest(timeoutMs?: number) {
    this.timeouts.push(timeoutMs);
    if (this.offline || !this.manifest) throw new Error('offline');
    this.saves = this.manifest;
    return this.manifest;
  }

  async saved() {
    return this.saves;
  }

  async download(
    manifest: BundleManifest,
    files: readonly BundleFile[],
    onProgress: (done: number, total: number) => void,
  ): Promise<Download> {
    this.downloads.push(files.map((f) => f.path));
    const dir = await tempDir('download');
    for (const file of files) await writeFile(path.join(dir, file.sha256), this.content.get(file.sha256)!);
    const total = files.reduce((sum, f) => sum + f.size, 0);
    onProgress(total, total);
    return { source: { manifest, pathOf: (file) => path.join(dir, file.sha256) }, dispose: async () => {} };
  }
}

class FakeMonitor extends EventEmitter<{ state: [GameState] }> {
  state: GameState = { kind: 'idle' };
  /** Whether Northstar's loader is in the game folder, so the EA app can start EA mode. */
  loader = false;
  launch = vi.fn(async () => this.set({ kind: 'running', external: false, startedAt: 1 }));
  canLaunchThroughEaApp = vi.fn(() => this.loader);
  launchThroughEaApp = vi.fn(async () =>
    this.set({ kind: 'running', external: false, startedAt: 1, mode: 'ea' }),
  );
  set(state: GameState) {
    this.state = state;
    this.emit('state', state);
  }
}

const controllers: LauncherController[] = [];
afterEach(() => {
  for (const c of controllers.splice(0)) c.dispose();
});

async function setup(feed: FakeFeed, extra: Partial<ControllerDeps> = {}) {
  const game = await fakeGameDir();
  const monitor = new FakeMonitor();
  const controller = new LauncherController({
    appVersion: '0.1.8',
    bundleDir: path.join(await tempDir('no-bundle'), 'client'),
    settings: new SettingsStore(path.join(await tempDir('settings'), 'settings.json')),
    monitor: monitor as unknown as GameMonitor,
    detectInstalls: async () => [{ dir: game, source: 'ea' }],
    isGameDir: async () => true,
    isGameRunning: async () => monitor.state.kind === 'running',
    feed,
    ...extra,
  });
  controllers.push(controller);
  return { game, monitor, controller };
}

const dll = (game: string) => fs.readFile(path.join(game, 'R2Revive', 'Northstar.dll'), 'utf8');

describe('LauncherController and client releases', () => {
  it('asks before the first install, then updates by itself, fetching only what changed', async () => {
    const feed = new FakeFeed();
    feed.publish(v1, '0.1.0');
    const { game, controller } = await setup(feed);
    await controller.init();
    await controller.syncClient();
    expect(controller.state.client).toEqual({ kind: 'not-installed' });
    expect(controller.state.bundle).toMatchObject({ version: '0.1.0', source: 'feed' });

    expect((await controller.installClient(false)).ok).toBe(true);
    expect(feed.downloads.at(-1)?.sort()).toEqual([
      'Northstar.dll',
      'R2ReviveLauncher.exe',
      'mods/R2Revive.Stats/mod.json',
    ]);
    expect(controller.state.client).toEqual({ kind: 'current', installedVersion: '0.1.0' });

    feed.publish({ ...v1, 'profile/Northstar.dll': 'dll 2' }, '0.2.0');
    await controller.syncClient();
    expect(feed.downloads.at(-1)).toEqual(['Northstar.dll']);
    expect(await dll(game)).toBe('dll 2');
    expect(controller.state.client).toEqual({ kind: 'current', installedVersion: '0.2.0' });
    expect(controller.state.clientUpdate).toMatchObject({ phase: 'idle', error: null });
  });

  it('waits for the game to close before updating', async () => {
    const feed = new FakeFeed();
    feed.publish(v1, '0.1.0');
    const { game, monitor, controller } = await setup(feed);
    await controller.init();
    await controller.installClient(false);
    monitor.set({ kind: 'running', external: false, startedAt: 1 });

    feed.publish({ ...v1, 'profile/Northstar.dll': 'dll 3' }, '0.3.0');
    await controller.syncClient();
    expect(controller.state.client).toEqual({ kind: 'outdated', installedVersion: '0.1.0' });
    expect(await dll(game)).toBe('dll 1');

    monitor.set({ kind: 'exited', code: 0, at: 2 });
    await vi.waitFor(async () => expect(await dll(game)).toBe('dll 3'));
    await vi.waitFor(() => expect(controller.state.client).toMatchObject({ kind: 'current' }));
  });

  it('says so when it never reached the feed, and keeps working from the last release it did', async () => {
    const feed = new FakeFeed();
    feed.offline = true;
    const { controller } = await setup(feed);
    await controller.init();
    await controller.syncClient();
    expect(controller.state.client).toEqual({ kind: 'no-bundle' });
    expect(controller.state.clientUpdate.error).toMatch(/could not reach/);

    feed.offline = false;
    feed.publish(v1, '0.1.0');
    await controller.syncClient();
    await controller.installClient(false);
    feed.offline = true;
    await controller.syncClient();
    expect(controller.state.client).toEqual({ kind: 'current', installedVersion: '0.1.0' });
    expect(controller.state.clientUpdate.error).toBeNull();
  });

  it('installs a release that came out since the last check before starting the game', async () => {
    const feed = new FakeFeed();
    feed.publish(v1, '0.1.0');
    const { game, monitor, controller } = await setup(feed);
    await controller.init();
    await controller.installClient(false);
    feed.publish({ ...v1, 'profile/Northstar.dll': 'dll 4' }, '0.4.0');
    // The release is known (as after an hourly check) but not installed yet.
    await (controller as unknown as { setTarget(m: BundleManifest): void }).setTarget(feed.manifest!);
    await controller.refresh();
    expect(controller.state.client.kind).toBe('outdated');

    await controller.launch();
    expect(await dll(game)).toBe('dll 4');
    expect(monitor.launch).toHaveBeenCalledWith(game, 'R2Revive', undefined, false, false);
  });

  it('asks the feed when Play is pressed and installs a release the launcher had not seen yet', async () => {
    const feed = new FakeFeed();
    feed.publish(v1, '0.1.0');
    const { game, monitor, controller } = await setup(feed);
    await controller.init();
    await controller.installClient(false);
    // Out since the last check: the launcher still thinks 0.1.0 is current.
    feed.publish({ ...v1, 'profile/Northstar.dll': 'dll 5' }, '0.5.0');
    expect(controller.state.client).toEqual({ kind: 'current', installedVersion: '0.1.0' });

    await controller.launch();
    expect(feed.timeouts.at(-1)).toBe(5000);
    expect(await dll(game)).toBe('dll 5');
    expect(controller.state.client).toEqual({ kind: 'current', installedVersion: '0.5.0' });
    expect(monitor.launch).toHaveBeenCalledTimes(1);
  });

  it('starts on the installed client when the feed does not answer at Play', async () => {
    const feed = new FakeFeed();
    feed.publish(v1, '0.1.0');
    const { game, monitor, controller } = await setup(feed);
    await controller.init();
    await controller.installClient(false);
    feed.offline = true;

    await controller.launch();
    expect(monitor.launch).toHaveBeenCalledWith(game, 'R2Revive', undefined, false, false);
    expect(controller.state.lastError).toBeNull();
  });

  it('starts the game once when Play is pressed twice during the check', async () => {
    const feed = new FakeFeed();
    feed.publish(v1, '0.1.0');
    const { monitor, controller } = await setup(feed);
    await controller.init();
    await controller.installClient(false);

    await Promise.all([controller.launch(), controller.launch()]);
    expect(monitor.launch).toHaveBeenCalledTimes(1);
  });

  it('starts EA mode from its own profile with -vanilla and the EA offer, without the launch code or the link', async () => {
    const feed = new FakeFeed();
    feed.publish(
      { ...v1, 'eaProfile/Northstar.dll': 'dll 1', 'eaProfile/mods/R2Revive.EA/mod.json': 'ea' },
      '0.2.0',
    );
    const { game, monitor, controller } = await setup(feed);
    await controller.init();
    await controller.syncClient();
    await controller.installClient(false);
    expect(controller.state).toMatchObject({ mode: 'revive', eaAvailable: true });

    await controller.setMode('ea');
    await controller.launch();
    // No Northstar loader in the game folder: the launcher starts it, with EAConnectionId so EA invites reach it.
    expect(monitor.launchThroughEaApp).not.toHaveBeenCalled();
    expect(monitor.launch).toHaveBeenLastCalledWith(
      game,
      'R2ReviveEA',
      { EAConnectionId: 'Origin.OFR.50.0001452' },
      true,
      false,
    );

    // Switching back happens in the launcher, between game starts.
    monitor.set({ kind: 'exited', code: 0, at: 3 });
    await controller.setMode('revive');
    await controller.setMode('elsewhere');
    expect(controller.state.mode).toBe('revive');
    await controller.launch();
    expect(monitor.launch).toHaveBeenLastCalledWith(game, 'R2Revive', undefined, false, false);
  });

  it('lets the EA app start EA mode when the loader is in the game folder, and only EA mode', async () => {
    const feed = new FakeFeed();
    feed.publish(
      { ...v1, 'eaProfile/Northstar.dll': 'dll 1', 'eaProfile/mods/R2Revive.EA/mod.json': 'ea' },
      '0.2.0',
    );
    const { game, monitor, controller } = await setup(feed);
    monitor.loader = true;
    await controller.init();
    await controller.syncClient();
    await controller.installClient(false);

    await controller.setMode('ea');
    await controller.launch();
    expect(monitor.canLaunchThroughEaApp).toHaveBeenCalledWith(game);
    expect(monitor.launchThroughEaApp).toHaveBeenCalledWith('R2ReviveEA');
    expect(monitor.launch).not.toHaveBeenCalled();

    // Revive mode keeps its own start: the launch code and the link travel in the game's environment.
    monitor.set({ kind: 'exited', code: 0, at: 3 });
    await controller.setMode('revive');
    await controller.launch();
    expect(monitor.launch).toHaveBeenLastCalledWith(game, 'R2Revive', undefined, false, false);
    expect(monitor.launchThroughEaApp).toHaveBeenCalledTimes(1);
  });

  it('tells the game the player agreed to the EA token check once the EA account is linked, in Revive mode only', async () => {
    const feed = new FakeFeed();
    feed.publish(
      { ...v1, 'eaProfile/Northstar.dll': 'dll 1', 'eaProfile/mods/R2Revive.EA/mod.json': 'ea' },
      '0.2.0',
    );
    let linked = false;
    const { game, monitor, controller } = await setup(feed, { tokenConsent: () => linked });
    await controller.init();
    await controller.syncClient();
    await controller.installClient(false);

    await controller.launch();
    expect(monitor.launch).toHaveBeenLastCalledWith(game, 'R2Revive', undefined, false, false);

    monitor.set({ kind: 'exited', code: 0, at: 3 });
    linked = true;
    await controller.launch();
    expect(monitor.launch).toHaveBeenLastCalledWith(game, 'R2Revive', undefined, false, true);

    // EA mode never signs in to Revive.
    monitor.set({ kind: 'exited', code: 0, at: 4 });
    await controller.setMode('ea');
    await controller.launch();
    expect(monitor.launch).toHaveBeenLastCalledWith(game, 'R2ReviveEA', expect.anything(), true, false);
  });

  describe('a game folder Windows does not let the player change (EA app, Program Files)', () => {
    /** A folder that turns writable once the grant succeeds, as icacls makes it. */
    function lockedFolder(grantResult: GrantResult = { ok: true }) {
      const folder = { writable: false };
      const grant = vi.fn(async () => {
        if (grantResult.ok) folder.writable = true;
        return grantResult;
      });
      return { folder, grant, folderAccess: { canWrite: async () => folder.writable, grant } };
    }

    it('asks for access before the first install, then installs once Windows allows it', async () => {
      const feed = new FakeFeed();
      feed.publish(v1, '0.1.0');
      const { grant, folderAccess } = lockedFolder();
      const { game, controller } = await setup(feed, { folderAccess });
      await controller.init();
      await controller.syncClient();
      expect(controller.state).toMatchObject({ client: { kind: 'not-installed' }, needsFolderAccess: true });

      const outcome = await controller.allowFolderAccess();
      expect(grant).toHaveBeenCalledWith(game);
      expect(outcome.ok).toBe(true);
      expect(controller.state).toMatchObject({
        client: { kind: 'current', installedVersion: '0.1.0' },
        needsFolderAccess: false,
        busy: null,
      });
    });

    it('keeps asking when Windows says no, and shows why', async () => {
      const feed = new FakeFeed();
      feed.publish(v1, '0.1.0');
      const { folderAccess } = lockedFolder({ ok: false, error: 'Windows did not give permission.' });
      const { controller } = await setup(feed, { folderAccess });
      await controller.init();
      await controller.syncClient();

      const outcome = await controller.allowFolderAccess();
      expect(outcome).toMatchObject({ ok: false, accessDenied: true });
      expect(controller.state).toMatchObject({
        client: { kind: 'not-installed' },
        needsFolderAccess: true,
        lastError: 'Windows did not give permission.',
        busy: null,
      });
    });

    it('waits for Allow access instead of retrying an update every hour', async () => {
      const feed = new FakeFeed();
      feed.publish(v1, '0.1.0');
      const { folder, grant, folderAccess } = lockedFolder();
      folder.writable = true;
      const { game, controller } = await setup(feed, { folderAccess });
      await controller.init();
      await controller.installClient(false);
      // The EA app's repair, say, put the folder back to read-only.
      folder.writable = false;

      feed.publish({ ...v1, 'profile/Northstar.dll': 'dll 2' }, '0.2.0');
      await controller.syncClient();
      expect(controller.state).toMatchObject({ client: { kind: 'outdated' }, needsFolderAccess: true });
      expect(feed.downloads).toHaveLength(1);

      await controller.allowFolderAccess();
      expect(grant).toHaveBeenCalledTimes(1);
      expect(await dll(game)).toBe('dll 2');
      expect(controller.state.needsFolderAccess).toBe(false);
    });

    it('asks Windows again when a write inside the folder was refused, though the folder itself is writable', async () => {
      const feed = new FakeFeed();
      feed.publish(v1, '0.1.0');
      const { folder, grant, folderAccess } = lockedFolder();
      folder.writable = true;
      let refuse = true;
      // A refused write anywhere in the install comes back as EPERM; this one comes from the running-game check.
      const isGameRunning = async () => {
        if (refuse) throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
        return false;
      };
      const { controller } = await setup(feed, { folderAccess, isGameRunning });
      await controller.init();
      await controller.syncClient();
      expect(controller.state.needsFolderAccess).toBe(false);

      const failed = await controller.installClient(false);
      expect(failed).toMatchObject({ ok: false, accessDenied: true });
      expect(controller.state).toMatchObject({
        needsFolderAccess: true,
        lastError: expect.stringMatching(/didn't let Revive write/),
      });

      grant.mockImplementationOnce(async () => {
        refuse = false;
        return { ok: true };
      });
      expect((await controller.allowFolderAccess()).ok).toBe(true);
      expect(grant).toHaveBeenCalledTimes(1);
      expect(controller.state).toMatchObject({ client: { kind: 'current' }, needsFolderAccess: false });
    });

    it('installs without asking Windows when the folder became writable meanwhile', async () => {
      const feed = new FakeFeed();
      feed.publish(v1, '0.1.0');
      const { folder, grant, folderAccess } = lockedFolder();
      const { controller } = await setup(feed, { folderAccess });
      await controller.init();
      await controller.syncClient();
      expect(controller.state.needsFolderAccess).toBe(true);

      folder.writable = true;
      expect((await controller.allowFolderAccess()).ok).toBe(true);
      expect(grant).not.toHaveBeenCalled();
    });
  });

  it('has no EA mode with a client that carries none', async () => {
    const feed = new FakeFeed();
    feed.publish(v1, '0.1.0');
    const { monitor, controller } = await setup(feed);
    await controller.init();
    await controller.syncClient();
    await controller.installClient(false);
    expect(controller.state.eaAvailable).toBe(false);
    await controller.setMode('ea');
    await controller.launch();
    expect(controller.state.lastError).toMatch(/no EA mode/);
    expect(monitor.launch).not.toHaveBeenCalled();
  });
});
