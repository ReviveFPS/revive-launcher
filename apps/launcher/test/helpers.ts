import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';
import { bundleSourcePath, type Bundle, type BundleFile, type BundleManifest } from '../src/main/bundle';

const created: string[] = [];

// Every test file that uses these helpers removes its temp folders when it finishes.
afterAll(async () => {
  await Promise.all(created.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

export async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `revive-launcher-${prefix}-`));
  created.push(dir);
  return dir;
}

export async function writeFile(file: string, content: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

/** A fake Titanfall 2 folder with just the exe. */
export async function fakeGameDir(): Promise<string> {
  const dir = await tempDir('game');
  await writeFile(path.join(dir, 'Titanfall2.exe'), 'not really');
  return dir;
}

/** The files of a client, from a map of `${target}/${path}` -> content. */
export function fakeFiles(files: Record<string, string>): BundleFile[] {
  return Object.entries(files).map(([key, content]) => {
    const slash = key.indexOf('/');
    return {
      target: key.slice(0, slash) as BundleFile['target'],
      path: key.slice(slash + 1),
      sha256: createHash('sha256').update(content).digest('hex'),
      size: Buffer.byteLength(content),
    };
  });
}

/** A client manifest (schema 2) for these files; the fingerprint is `fp-<version>`. EA files make an EA profile. */
export function fakeManifest(files: Record<string, string>, version = '1.0.0'): BundleManifest {
  const hasEa = Object.keys(files).some((key) => key.startsWith('eaProfile/'));
  return {
    schema: 2,
    version,
    fingerprint: `fp-${version}`,
    profile: 'R2Revive',
    ...(hasEa ? { eaProfile: 'R2ReviveEA' } : {}),
    gateway: 'https://gateway.revivefps.com',
    r2revive: { commit: 'abc1234' },
    northstar: { version: '1.31.14' },
    createdAt: new Date(0).toISOString(),
    files: fakeFiles(files),
  };
}

/** A staged client like scripts/stage-client.mjs writes, from a map of `${target}/${path}` -> content. */
export async function fakeBundle(files: Record<string, string>, version = '1.0.0'): Promise<Bundle> {
  const dir = await tempDir('bundle');
  for (const [key, content] of Object.entries(files)) {
    const slash = key.indexOf('/');
    await writeFile(
      path.join(dir, 'files', key.slice(0, slash), ...key.slice(slash + 1).split('/')),
      content,
    );
  }
  const manifest = fakeManifest(files, version);
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  return { dir, manifest, pathOf: (file) => bundleSourcePath(dir, file) };
}
