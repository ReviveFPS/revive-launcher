import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadBundle, validateManifest } from '../src/main/bundle';
import {
  backupDirName,
  filesToCopy,
  getClientStatus,
  installClient,
  MARKER_FILE,
  readMarker,
} from '../src/main/profile';
import { fakeBundle, fakeGameDir, writeFile } from './helpers';

const notRunning = async () => false;
const at = new Date(2026, 10, 23, 4, 12);

const v1 = {
  'root/R2ReviveLauncher.exe': 'launcher v1',
  'profile/Northstar.dll': 'dll v1',
  'profile/mods/Northstar.Client/mod.json': '{"Name":"Northstar.Client"}',
  'profile/mods/Old.Mod/mod.json': 'old',
};

describe('client profile install', () => {
  it('installs into a game folder without a profile and writes the marker last', async () => {
    const game = await fakeGameDir();
    const bundle = await fakeBundle(v1);
    expect(await getClientStatus(game, bundle)).toEqual({ kind: 'not-installed' });

    const outcome = await installClient(game, bundle, {
      allowBackup: false,
      isGameRunning: notRunning,
      now: () => at,
    });
    expect(outcome).toEqual({ ok: true, backupDir: undefined });
    expect(await fs.readFile(path.join(game, 'R2ReviveLauncher.exe'), 'utf8')).toBe('launcher v1');
    expect(await fs.readFile(path.join(game, 'R2Revive', 'Northstar.dll'), 'utf8')).toBe('dll v1');
    const marker = await readMarker(path.join(game, 'R2Revive'));
    expect(marker?.version).toBe('1.0.0');
    expect(Object.keys(marker?.files ?? {})).toHaveLength(4);
    expect(await getClientStatus(game, bundle)).toEqual({ kind: 'current', installedVersion: '1.0.0' });
  });

  it('asks before touching an R2Revive folder it did not create, then moves it aside intact', async () => {
    const game = await fakeGameDir();
    const bundle = await fakeBundle(v1);
    // Someone's own profile: their stats, notes and logs must survive untouched.
    await writeFile(path.join(game, 'R2Revive', 'stats', 'matches.jsonl'), 'precious');
    await writeFile(path.join(game, 'R2Revive', 'Northstar.dll'), 'their dll');
    expect(await getClientStatus(game, bundle)).toEqual({ kind: 'foreign' });

    const refused = await installClient(game, bundle, {
      allowBackup: false,
      isGameRunning: notRunning,
      now: () => at,
    });
    expect(refused).toEqual({ ok: false, needsConsent: true });
    expect(await fs.readFile(path.join(game, 'R2Revive', 'Northstar.dll'), 'utf8')).toBe('their dll');

    const done = await installClient(game, bundle, {
      allowBackup: true,
      isGameRunning: notRunning,
      now: () => at,
    });
    expect(done.ok).toBe(true);
    expect(done.backupDir).toBe(path.join(game, 'R2Revive.backup-20261123-0412'));
    expect(await fs.readFile(path.join(done.backupDir!, 'stats', 'matches.jsonl'), 'utf8')).toBe('precious');
    expect(await fs.readFile(path.join(done.backupDir!, 'Northstar.dll'), 'utf8')).toBe('their dll');
    expect(await fs.readFile(path.join(game, 'R2Revive', 'Northstar.dll'), 'utf8')).toBe('dll v1');
  });

  it('picks a new backup name when one already exists', async () => {
    const game = await fakeGameDir();
    const bundle = await fakeBundle(v1);
    await fs.mkdir(path.join(game, 'R2Revive.backup-20261123-0412'));
    await writeFile(path.join(game, 'R2Revive', 'x.txt'), 'x');
    const done = await installClient(game, bundle, {
      allowBackup: true,
      isGameRunning: notRunning,
      now: () => at,
    });
    expect(done.backupDir).toBe(path.join(game, 'R2Revive.backup-20261123-0412-2'));
  });

  it('updates in place: replaces changed files, removes files it no longer ships, keeps everything else', async () => {
    const game = await fakeGameDir();
    await installClient(game, await fakeBundle(v1), { allowBackup: false, isGameRunning: notRunning });
    await writeFile(path.join(game, 'R2Revive', 'logs', 'nslog1.txt'), 'log');
    await writeFile(path.join(game, 'R2Revive', 'enabledmods.json'), '{}');

    const v2 = await fakeBundle(
      {
        'root/R2ReviveLauncher.exe': 'launcher v1',
        'profile/Northstar.dll': 'dll v2',
        'profile/mods/Northstar.Client/mod.json': '{"Name":"Northstar.Client"}',
      },
      '2.0.0',
    );
    expect(await getClientStatus(game, v2)).toEqual({ kind: 'outdated', installedVersion: '1.0.0' });
    expect((await installClient(game, v2, { allowBackup: false, isGameRunning: notRunning })).ok).toBe(true);

    expect(await fs.readFile(path.join(game, 'R2Revive', 'Northstar.dll'), 'utf8')).toBe('dll v2');
    await expect(fs.stat(path.join(game, 'R2Revive', 'mods', 'Old.Mod', 'mod.json'))).rejects.toThrow();
    expect(await fs.readFile(path.join(game, 'R2Revive', 'logs', 'nslog1.txt'), 'utf8')).toBe('log');
    expect(await fs.readFile(path.join(game, 'R2Revive', 'enabledmods.json'), 'utf8')).toBe('{}');
    expect(await getClientStatus(game, v2)).toEqual({ kind: 'current', installedVersion: '2.0.0' });
  });

  it('reports a damaged install and repairs it', async () => {
    const game = await fakeGameDir();
    const bundle = await fakeBundle(v1);
    await installClient(game, bundle, { allowBackup: false, isGameRunning: notRunning });
    await fs.rm(path.join(game, 'R2Revive', 'Northstar.dll'));
    expect(await getClientStatus(game, bundle)).toEqual({
      kind: 'damaged',
      installedVersion: '1.0.0',
      missing: 1,
    });
    expect((await installClient(game, bundle, { allowBackup: false, isGameRunning: notRunning })).ok).toBe(
      true,
    );
    expect(await getClientStatus(game, bundle)).toEqual({ kind: 'current', installedVersion: '1.0.0' });
  });

  it('refuses while the game runs', async () => {
    const game = await fakeGameDir();
    const outcome = await installClient(game, await fakeBundle(v1), {
      allowBackup: false,
      isGameRunning: async () => true,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toMatch(/running/);
    await expect(fs.stat(path.join(game, 'R2Revive'))).rejects.toThrow();
  });

  it('stops when its own copy of a file is damaged', async () => {
    const game = await fakeGameDir();
    const bundle = await fakeBundle(v1);
    await fs.writeFile(path.join(bundle.dir, 'files', 'profile', 'Northstar.dll'), 'tampered');
    const outcome = await installClient(game, bundle, { allowBackup: false, isGameRunning: notRunning });
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toMatch(/damaged/);
    expect(await readMarker(path.join(game, 'R2Revive'))).toBeNull();
  });

  it('loads a staged bundle and ignores placeholders', async () => {
    const bundle = await fakeBundle(v1);
    expect((await loadBundle(bundle.dir))?.manifest.version).toBe('1.0.0');
    await fs.writeFile(
      path.join(bundle.dir, 'manifest.json'),
      JSON.stringify({ ...bundle.manifest, placeholder: true, files: [] }),
    );
    expect(await loadBundle(bundle.dir)).toBeNull();
    expect(await loadBundle(path.join(bundle.dir, 'nope'))).toBeNull();
  });

  it('takes a client an older launcher installed as current when its content is the same release', async () => {
    const game = await fakeGameDir();
    const bundle = await fakeBundle(v1);
    await installClient(game, bundle, { allowBackup: false, isGameRunning: notRunning });
    // Launchers before client releases wrote the fingerprint as the version and no fingerprint field.
    const markerPath = path.join(game, 'R2Revive', MARKER_FILE);
    const old = JSON.parse(await fs.readFile(markerPath, 'utf8'));
    delete old.fingerprint;
    old.version = 'fp-1.0.0';
    await fs.writeFile(markerPath, JSON.stringify(old));
    expect(await getClientStatus(game, bundle)).toEqual({ kind: 'current', installedVersion: '1.0.0' });
    expect(await getClientStatus(game, await fakeBundle(v1, '1.0.1'))).toEqual({
      kind: 'outdated',
      installedVersion: 'fp-1.0.0',
    });
  });

  it('lists only the files whose installed copy differs', async () => {
    const game = await fakeGameDir();
    await installClient(game, await fakeBundle(v1), { allowBackup: false, isGameRunning: notRunning });
    const v2 = await fakeBundle(
      { ...v1, 'profile/Northstar.dll': 'dll v2', 'profile/new.txt': 'new' },
      '2.0.0',
    );
    expect((await filesToCopy(game, v2)).map((f) => f.path).sort()).toEqual(['Northstar.dll', 'new.txt']);
  });

  it("installs EA mode's profile next to Revive's, and refuses EA files without an EA profile name", async () => {
    const game = await fakeGameDir();
    const withEa = await fakeBundle(
      { ...v1, 'eaProfile/Northstar.dll': 'dll v1', 'eaProfile/mods/R2Revive.Stats/mod.json': 'stats' },
      '2.0.0',
    );
    expect((await installClient(game, withEa, { allowBackup: false, isGameRunning: notRunning })).ok).toBe(
      true,
    );
    expect(
      await fs.readFile(path.join(game, 'R2ReviveEA', 'mods', 'R2Revive.Stats', 'mod.json'), 'utf8'),
    ).toBe('stats');
    expect(await getClientStatus(game, withEa)).toEqual({ kind: 'current', installedVersion: '2.0.0' });

    const { eaProfile: _drop, ...noEaName } = withEa.manifest;
    expect(() => validateManifest(noEaName)).toThrow(/Bad file entry/);
    expect(() => validateManifest({ ...withEa.manifest, eaProfile: 'R2Revive' })).toThrow(/EA profile/);
    expect(() => validateManifest({ ...withEa.manifest, eaProfile: '../Windows' })).toThrow(/EA profile/);
  });

  it('names backups by local time', () => {
    expect(backupDirName('R2Revive', at)).toBe('R2Revive.backup-20261123-0412');
  });

  it('treats a marker from someone else as foreign', async () => {
    const game = await fakeGameDir();
    await writeFile(
      path.join(game, 'R2Revive', MARKER_FILE),
      JSON.stringify({ managedBy: 'someone-else', version: 'x' }),
    );
    expect(await getClientStatus(game, await fakeBundle(v1))).toEqual({ kind: 'foreign' });
  });
});
