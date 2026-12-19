import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  checkBuild,
  parseStagedRecord,
  releaseNotesText,
  sameFiles,
  stagedRecordText,
} from '../scripts/lib/launcherrelease.mjs';
import { tempDir } from './helpers';

const COMMIT = 'a'.repeat(40);

/** A build like `electron-forge make` leaves in out/make/squirrel.windows/x64 (the parts the checks read). */
async function fakeBuild(
  version: string,
  { nuspecVersion = version, client = { placeholder: true } as object, releases = '' } = {},
) {
  const dir = await tempDir('launcher-build');
  const nupkg = Buffer.from(
    zipSync({
      'ReviveFPS.nuspec': strToU8(
        `<package><metadata><version>${nuspecVersion}</version></metadata></package>`,
      ),
      'lib/net45/resources/client/manifest.json': strToU8(JSON.stringify(client)),
      'lib/net45/ReviveFPS.exe': strToU8('exe'),
    }),
  );
  const file = `ReviveFPS-${version}-full.nupkg`;
  await fs.writeFile(path.join(dir, file), nupkg);
  await fs.writeFile(path.join(dir, 'ReviveFPS-Setup.exe'), 'setup');
  const sha1 = createHash('sha1').update(nupkg).digest('hex').toUpperCase();
  await fs.writeFile(path.join(dir, 'RELEASES'), releases || `${sha1} ${file} ${nupkg.length}`);
  return { dir, nupkg, file };
}

describe('checkBuild', () => {
  it('returns the package and every file a release uploads', async () => {
    const { dir, nupkg, file } = await fakeBuild('0.2.0');
    const build = await checkBuild(dir, '0.2.0');
    expect(build.pkg).toEqual({
      file,
      size: nupkg.length,
      sha256: createHash('sha256').update(nupkg).digest('hex'),
      sha1: createHash('sha1').update(nupkg).digest('hex'),
    });
    expect(Object.keys(build.files)).toEqual([file, 'ReviveFPS-Setup.exe', 'RELEASES']);
    expect(build.files['ReviveFPS-Setup.exe']).toEqual({
      size: 5,
      sha256: createHash('sha256').update('setup').digest('hex'),
    });
  });

  it('refuses another version, a client built in, a RELEASES that lists something else, a missing file', async () => {
    await expect(
      checkBuild((await fakeBuild('0.2.0', { nuspecVersion: '0.1.9' })).dir, '0.2.0'),
    ).rejects.toThrow(/not version 0.2.0/);
    await expect(
      checkBuild((await fakeBuild('0.2.0', { client: { schema: 1, files: [] } })).dir, '0.2.0'),
    ).rejects.toThrow(/client built in/);
    const other = `${'B'.repeat(40)} ReviveFPS-0.2.0-full.nupkg 10`;
    await expect(checkBuild((await fakeBuild('0.2.0', { releases: other })).dir, '0.2.0')).rejects.toThrow(
      /RELEASES does not list exactly/,
    );
    const { dir } = await fakeBuild('0.2.0');
    await expect(checkBuild(dir, '0.2.1')).rejects.toThrow(/ReviveFPS-0.2.1-full.nupkg is missing/);
    await fs.rm(path.join(dir, 'ReviveFPS-Setup.exe'));
    await expect(checkBuild(dir, '0.2.0')).rejects.toThrow(/ReviveFPS-Setup.exe is missing/);
  });
});

describe('staged.json', () => {
  it('round-trips and compares files by size and hash', async () => {
    const { dir } = await fakeBuild('0.2.0');
    const { files } = await checkBuild(dir, '0.2.0');
    const text = stagedRecordText({ version: '0.2.0', commit: COMMIT, run: { id: 7, attempt: 1 }, files });
    const record = parseStagedRecord(text);
    expect(record).toMatchObject({ kind: 'revive-launcher-staged', version: '0.2.0', commit: COMMIT });
    expect(sameFiles(record.files, files)).toBe(true);

    const changed = { ...files, RELEASES: { size: files['RELEASES']!.size, sha256: 'f'.repeat(64) } };
    expect(sameFiles(changed, files)).toBe(false);
    const fewer = structuredClone(files);
    delete fewer['RELEASES'];
    expect(sameFiles(fewer, files)).toBe(false);
  });

  it('refuses records it does not understand', () => {
    const files = {
      'a.nupkg': { size: 1, sha256: 'a'.repeat(64) },
      'b.exe': { size: 1, sha256: 'b'.repeat(64) },
      RELEASES: { size: 1, sha256: 'c'.repeat(64) },
    };
    const good = JSON.parse(stagedRecordText({ version: '0.2.0', commit: COMMIT, run: null, files }));
    expect(parseStagedRecord(JSON.stringify(good)).run).toBeNull();
    const bad = (change: object) => () => parseStagedRecord(JSON.stringify({ ...good, ...change }));
    expect(bad({ kind: 'revive-launcher' })).toThrow(/not a launcher build/);
    expect(bad({ commit: 'abc1234' })).toThrow(/not a launcher build/);
    expect(bad({ version: '0.2' })).toThrow(/not a launcher build/);
    expect(bad({ files: { ...files, '../x': files.RELEASES } })).toThrow(/not a launcher build/);
    expect(bad({ files: { ...files, RELEASES: { size: 1, sha256: 'nope' } } })).toThrow(
      /not a launcher build/,
    );
  });
});

describe('releaseNotesText', () => {
  const link =
    '[Download the installer](https://launcher.revivefps.com/updates/win32/x64/ReviveFPS-Setup.exe)';

  it('links to the installer and lists the changes', () => {
    const notes = releaseNotesText({
      liveVersion: '0.1.24',
      changes: 'abc1234 Stats: fix a chart\ndef5678 Bump @types/node from 22.1.0 to 22.2.0',
    });
    expect(notes).toContain(link);
    expect(notes).toContain('## Changes since 0.1.24\n\n- abc1234 Stats: fix a chart\n');
    expect(notes).toContain('- def5678 Bump `@types/node` from');
  });

  it('leaves the list out when there is nothing to compare with', () => {
    expect(releaseNotesText({})).toContain(link);
    expect(releaseNotesText({})).not.toContain('Changes');
    expect(releaseNotesText({ liveVersion: '0.1.24', changes: '' })).not.toContain('Changes');
  });
});
