// Installs the staged client (client/, from scripts/stage-client.mjs) into a fake game folder in the temp folder.
// Skipped when no real client is staged (CI stages a placeholder).
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadBundle, sha256File } from '../src/main/bundle';
import { getClientStatus, installClient } from '../src/main/profile';
import { fakeGameDir, writeFile } from './helpers';

const bundle = await loadBundle(path.join(__dirname, '..', 'client'));

describe.skipIf(!bundle)('staged client', () => {
  it('installs every file with the right hash, over an existing developer profile', async () => {
    const game = await fakeGameDir();
    await writeFile(path.join(game, 'R2Revive', 'stats', 'mine.jsonl'), 'keep me');
    await writeFile(path.join(game, 'R2ReviveLauncher.exe'), 'an older launcher exe');

    const outcome = await installClient(game, bundle!, {
      allowBackup: true,
      isGameRunning: async () => false,
    });
    expect(outcome.error).toBeUndefined();
    expect(outcome.ok).toBe(true);
    expect(await fs.readFile(path.join(outcome.backupDir!, 'stats', 'mine.jsonl'), 'utf8')).toBe('keep me');

    for (const file of bundle!.manifest.files) {
      const { profile, eaProfile } = bundle!.manifest;
      const base =
        file.target === 'root'
          ? game
          : path.join(game, file.target === 'eaProfile' && eaProfile ? eaProfile : profile);
      expect(await sha256File(path.join(base, ...file.path.split('/'))), file.path).toBe(file.sha256);
    }
    const cfg = await fs.readFile(
      path.join(game, 'R2Revive', 'mods', 'Northstar.Client', 'mod', 'cfg', 'autoexec_ns_client.cfg'),
      'utf8',
    );
    expect(cfg).toContain(`ns_masterserver_hostname "${bundle!.manifest.gateway}"`);
    expect(cfg).not.toContain('northstar.tf');
    expect(await getClientStatus(game, bundle)).toMatchObject({ kind: 'current' });

    // A second run copies nothing and stays current.
    expect(
      (await installClient(game, bundle!, { allowBackup: false, isGameRunning: async () => false })).ok,
    ).toBe(true);
  }, 120_000);
});
