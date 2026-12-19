import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { GameState, UpdateStatus } from '../src/shared/api';
import { GameMonitor } from '../src/main/launch';
import { readLogChunk } from '../src/main/logs';
import { createUpdateManager, type UpdaterApp, type UpdaterNative } from '../src/main/updates';
import { tempDir, writeFile } from './helpers';

class FakeChild extends EventEmitter {
  unref() {}
}

describe('GameMonitor', () => {
  it('follows a game it started from spawn to exit', async () => {
    const child = new FakeChild();
    const spawn = vi.fn(() => child as unknown as ChildProcess);
    const monitor = new GameMonitor({ spawn, isGameRunning: async () => false, now: () => 7 });
    const states: GameState[] = [];
    monitor.on('state', (s) => states.push(s));

    await monitor.launch('C:\\Games\\Titanfall2', 'R2Revive', { RV_LINK_CODE: 'rvl_code' });
    // The launch code goes to the game in its environment, never on the (logged) command line.
    expect(spawn).toHaveBeenCalledWith(
      path.join('C:\\Games\\Titanfall2', 'R2ReviveLauncher.exe'),
      ['-profile=R2Revive', '-novid', '-noallocconsole'],
      'C:\\Games\\Titanfall2',
      { RV_LINK_CODE: 'rvl_code' },
    );
    child.emit('spawn');
    await expect(monitor.launch('C:\\Games\\Titanfall2', 'R2Revive')).rejects.toThrow(/already running/);
    child.emit('exit', 0);
    expect(states.map((s) => s.kind)).toEqual(['starting', 'running', 'exited']);
    expect(monitor.state).toEqual({ kind: 'exited', code: 0, at: 7 });
  });

  it('reports a game that fails to start', async () => {
    const child = new FakeChild();
    const monitor = new GameMonitor({
      spawn: () => child as unknown as ChildProcess,
      isGameRunning: async () => false,
    });
    await monitor.launch('C:\\Games\\Titanfall2', 'R2Revive');
    child.emit('error', new Error('spawn ENOENT'));
    expect(monitor.state).toEqual({ kind: 'error', message: 'Could not start the game: spawn ENOENT' });
  });

  it('notices a game running outside the launcher', async () => {
    let running = true;
    const monitor = new GameMonitor({ isGameRunning: async () => running, now: () => 1 });
    await monitor.poll();
    expect(monitor.state).toEqual({ kind: 'running', external: true, startedAt: 1 });
    await expect(monitor.launch('C:\\x', 'R2Revive')).rejects.toThrow(/already running/);
    running = false;
    await monitor.poll();
    expect(monitor.state.kind).toBe('exited');
  });

  describe('EA mode started by the EA app', () => {
    // The link tested by hand on 2026-12-12: the EA app took the content id and the arguments as written.
    const LINK =
      'origin2://game/launch?offerIds=1039093&cmdParams=-northstar%20-profile%3DR2ReviveEA%20-vanilla%20-novid%20-noallocconsole';

    it('opens the EA app link, then follows the game it starts through the process list', async () => {
      let running = false;
      const openUrl = vi.fn(async () => {});
      const spawn = vi.fn();
      const monitor = new GameMonitor({
        openUrl,
        spawn,
        isGameRunning: async () => running,
        now: () => 5,
        eaAppPollMs: 60_000,
      });
      const states: GameState[] = [];
      monitor.on('state', (s) => states.push(s));

      await monitor.launchThroughEaApp('R2ReviveEA');
      expect(openUrl).toHaveBeenCalledWith(LINK);
      expect(spawn).not.toHaveBeenCalled();
      expect(monitor.state).toEqual({ kind: 'starting' });
      await expect(monitor.launchThroughEaApp('R2ReviveEA')).rejects.toThrow(/already running/);

      await monitor.poll();
      expect(monitor.state).toEqual({ kind: 'starting' });
      running = true;
      await monitor.poll();
      // Started for this launcher: not "external", so friends see it as in game.
      expect(monitor.state).toEqual({ kind: 'running', external: false, startedAt: 5, mode: 'ea' });
      running = false;
      await monitor.poll();
      expect(states.map((s) => s.kind)).toEqual(['starting', 'running', 'exited']);
    });

    it('gives up when the EA app does not start the game', async () => {
      let now = 0;
      const monitor = new GameMonitor({
        openUrl: async () => {},
        isGameRunning: async () => false,
        now: () => now,
        eaAppPollMs: 60_000,
      });
      await monitor.launchThroughEaApp('R2ReviveEA');
      now = 89_999;
      await monitor.poll();
      expect(monitor.state.kind).toBe('starting');
      now = 90_000;
      await monitor.poll();
      expect(monitor.state).toEqual({
        kind: 'error',
        message: 'The EA app did not start Titanfall 2. Check the EA app window.',
      });
    });

    it('reports a link Windows could not open', async () => {
      const monitor = new GameMonitor({
        openUrl: async () => {
          throw new Error('no app for origin2');
        },
        isGameRunning: async () => false,
      });
      await monitor.launchThroughEaApp('R2ReviveEA');
      expect(monitor.state).toEqual({
        kind: 'error',
        message: 'Could not ask the EA app to start the game: no app for origin2',
      });
    });

    it('needs Northstar’s loader in the game folder', () => {
      const fileExists = vi.fn((file: string) => file.endsWith('wsock32.dll'));
      const monitor = new GameMonitor({ fileExists });
      expect(monitor.canLaunchThroughEaApp('C:\\Games\\Titanfall2')).toBe(true);
      expect(fileExists).toHaveBeenCalledWith(
        path.join('C:\\Games\\Titanfall2', 'bin', 'x64_retail', 'wsock32.dll'),
      );
    });
  });
});

describe('readLogChunk', () => {
  it('starts with the newest log, then returns only what was appended', async () => {
    const profile = await tempDir('profile');
    const older = path.join(profile, 'logs', 'nslog20261122.txt');
    const newer = path.join(profile, 'logs', 'nslog20261123.txt');
    await writeFile(older, 'old\n');
    await writeFile(newer, 'line 1\n');
    await fs.utimes(older, new Date(1000), new Date(1000));

    const first = await readLogChunk(profile, null, 0);
    expect(first).toMatchObject({ file: newer, text: 'line 1\n', reset: true });

    await fs.appendFile(newer, 'line 2\n');
    const second = await readLogChunk(profile, first.file, first.offset);
    expect(second).toMatchObject({ file: newer, text: 'line 2\n', reset: false });

    const idle = await readLogChunk(profile, second.file, second.offset);
    expect(idle.text).toBe('');
  });

  it('copes with no logs folder', async () => {
    const profile = await tempDir('profile');
    expect(await readLogChunk(profile, null, 0)).toEqual({ file: null, offset: 0, text: '', reset: false });
  });
});

describe('update manager', () => {
  function fakeApp(isPackaged: boolean): UpdaterApp {
    return { isPackaged, getVersion: () => '0.1.0', once: () => {}, removeListener: () => {} };
  }

  function fakeUpdater() {
    const emitter = new EventEmitter();
    const native = {
      on: (e: string, l: (...a: unknown[]) => void) => emitter.on(e, l),
      removeListener: (e: string, l: (...a: unknown[]) => void) => emitter.removeListener(e, l),
      setFeedURL: vi.fn(),
      checkForUpdates: vi.fn(),
      quitAndInstall: vi.fn(),
    };
    return { native: native as UpdaterNative & typeof native, emitter };
  }

  const FEED = 'https://launcher.revivefps.com/updates/win32/x64';
  const LOCAL = 'C:\\Users\\player\\AppData\\Roaming\\ReviveFPS\\launcher-update';
  const quiet = { log: () => {}, warn: () => {} };

  /** An update source that hands out a checked local folder, or says the launcher is current. */
  function fakeSource(answer: 'ready' | 'current' | Error, download = false) {
    return {
      prepare: vi.fn(async (_current: string, onDownloading: () => void) => {
        if (answer instanceof Error) throw answer;
        if (answer === 'current') return { kind: 'current' as const, version: '0.1.0' };
        if (download) onDownloading();
        return { kind: 'ready' as const, version: '0.2.0', dir: LOCAL };
      }),
      clear: vi.fn(async () => {}),
    };
  }

  /** Lets the source's promise settle so the manager reaches Squirrel. */
  const settled = () => new Promise((resolve) => setImmediate(resolve));

  it('is unavailable when not installed or without a feed', () => {
    const { native } = fakeUpdater();
    const dev = createUpdateManager({
      app: fakeApp(false),
      autoUpdater: native,
      feedUrl: 'https://x',
      source: fakeSource('ready'),
      platform: 'win32',
    });
    expect(dev.getStatus().phase).toBe('unavailable');
    const noFeed = createUpdateManager({
      app: fakeApp(true),
      autoUpdater: native,
      feedUrl: '',
      source: fakeSource('ready'),
      platform: 'win32',
    });
    expect(noFeed.getStatus()).toMatchObject({
      phase: 'unavailable',
      message: expect.stringMatching(/not set up/),
    });
  });

  it('hands Squirrel only the checked local folder, never the feed, and reports a downloaded update', async () => {
    const { native, emitter } = fakeUpdater();
    const source = fakeSource('ready', true);
    const statuses: UpdateStatus[] = [];
    const manager = createUpdateManager({
      app: fakeApp(true),
      autoUpdater: native,
      feedUrl: FEED,
      source,
      platform: 'win32',
      logger: quiet,
      onStatus: (s) => statuses.push(s),
    });
    const pending = manager.check();
    await settled();
    expect(source.prepare).toHaveBeenCalledWith('0.1.0', expect.any(Function));
    expect(native.setFeedURL).toHaveBeenCalledTimes(1);
    expect(native.setFeedURL).toHaveBeenCalledWith({ url: LOCAL });
    emitter.emit('update-available'); // Squirrel copying from the folder: still "downloading"
    emitter.emit('update-downloaded', {}, '', '0.2.0');
    const result = await pending;
    expect(result).toMatchObject({ phase: 'ready', updateAvailable: true, releaseName: '0.2.0' });
    expect(statuses.map((s) => s.phase)).toEqual(['checking', 'downloading', 'ready']);
    expect(source.clear).toHaveBeenCalled();
    manager.restart();
    expect(native.quitAndInstall).toHaveBeenCalled();
  });

  it('reports up to date without Squirrel when the signed release is not newer', async () => {
    const { native } = fakeUpdater();
    const manager = createUpdateManager({
      app: fakeApp(true),
      autoUpdater: native,
      feedUrl: FEED,
      source: fakeSource('current'),
      platform: 'win32',
      logger: quiet,
    });
    expect(await manager.check()).toMatchObject({ phase: 'up-to-date', updateAvailable: false });
    expect(native.setFeedURL).not.toHaveBeenCalled();
    expect(native.checkForUpdates).not.toHaveBeenCalled();
  });

  it('never reaches Squirrel when the release does not check out', async () => {
    const { native } = fakeUpdater();
    const manager = createUpdateManager({
      app: fakeApp(true),
      autoUpdater: native,
      feedUrl: FEED,
      source: fakeSource(new Error('The launcher update is not signed by Revive.')),
      platform: 'win32',
      logger: quiet,
    });
    await expect(manager.check()).rejects.toThrow(/not signed by Revive/);
    expect(manager.getStatus()).toMatchObject({
      phase: 'error',
      errorDetails: 'The launcher update is not signed by Revive.',
    });
    expect(native.setFeedURL).not.toHaveBeenCalled();
    expect(native.checkForUpdates).not.toHaveBeenCalled();
  });

  it('turns updater errors into a status instead of throwing at the window', async () => {
    const { native, emitter } = fakeUpdater();
    const manager = createUpdateManager({
      app: fakeApp(true),
      autoUpdater: native,
      feedUrl: FEED,
      source: fakeSource('ready'),
      platform: 'win32',
      logger: quiet,
    });
    const pending = manager.check();
    await settled();
    emitter.emit('error', new Error('404 RELEASES'));
    await expect(pending).rejects.toThrow('404 RELEASES');
    expect(manager.getStatus()).toMatchObject({ phase: 'error', errorDetails: '404 RELEASES' });
  });
});
