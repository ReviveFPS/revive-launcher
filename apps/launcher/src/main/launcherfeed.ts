import { createHash, type Hash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { checkEnvelope } from './envelope';

// The launcher's own updates. Squirrel.Windows checks a package only against the SHA-1
// that RELEASES lists, and RELEASES comes from the same place as the package, so whoever can write there could hand
// every launcher a program to run. The launcher therefore never gives Squirrel the feed. It reads the signed manifest
// that sits beside RELEASES,
//   https://launcher.revivefps.com/updates/win32/x64/launcher.json   (scripts/publish-launcher.mjs writes it)
// checks the signature against the keys it carries (launcherkeys.ts), downloads the package the manifest names and
// checks its size, SHA-256 and SHA-1, then writes a RELEASES of its own beside the package in a local folder and hands
// Squirrel that folder. Squirrel reads a local folder the way it reads a URL (it copies the package instead of
// downloading it, then checks the SHA-1 again).

export const LAUNCHER_MANIFEST = 'launcher.json';
export const LAUNCHER_MANIFEST_KIND = 'revive-launcher';
/** Under the launcher's userData folder: the verified package and the RELEASES that names it. */
const DOWNLOAD_DIR = 'launcher-update';
/** A release is about 160 MB; anything past this is not one. */
const MAX_PACKAGE_BYTES = 1024 * 1024 * 1024;
const VERSION = /^\d+\.\d+\.\d+$/;

export interface LauncherManifest {
  kind: typeof LAUNCHER_MANIFEST_KIND;
  schema: 1;
  version: string;
  /** The commit the release was built from (informational). */
  commit?: string;
  /** Squirrel's full package, e.g. ReviveFPS-0.1.15-full.nupkg; hashes in lowercase hex. */
  package: { file: string; size: number; sha256: string; sha1: string };
}

/** -1, 0 or 1 for two x.y.z versions. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export function validateLauncherManifest(value: unknown): LauncherManifest {
  const m = value as Partial<LauncherManifest> | null;
  const p = m?.package as Partial<LauncherManifest['package']> | undefined;
  if (m?.kind !== LAUNCHER_MANIFEST_KIND) throw new Error('This is not a launcher release.');
  if (m.schema !== 1)
    throw new Error(
      'The launcher update is in a format this launcher does not know. Reinstall the launcher.',
    );
  if (typeof m.version !== 'string' || !VERSION.test(m.version))
    throw new Error('The launcher update has no valid version.');
  if (m.commit !== undefined && (typeof m.commit !== 'string' || !/^[0-9a-f]{7,40}$/.test(m.commit)))
    throw new Error('The launcher update names a bad commit.');
  if (
    !p ||
    p.file !== `ReviveFPS-${m.version}-full.nupkg` ||
    !Number.isSafeInteger(p.size) ||
    (p.size as number) <= 0 ||
    (p.size as number) > MAX_PACKAGE_BYTES ||
    typeof p.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(p.sha256) ||
    typeof p.sha1 !== 'string' ||
    !/^[0-9a-f]{40}$/.test(p.sha1)
  ) {
    throw new Error('The launcher update names a bad package.');
  }
  return {
    kind: LAUNCHER_MANIFEST_KIND,
    schema: 1,
    version: m.version,
    ...(m.commit ? { commit: m.commit } : {}),
    package: { file: p.file, size: p.size as number, sha256: p.sha256, sha1: p.sha1 },
  };
}

/** Checks the envelope's signature against `publicKeys` and returns the manifest inside; throws when it does not hold. */
export function openLauncherEnvelope(text: string, publicKeys: readonly string[]): LauncherManifest {
  const checked = checkEnvelope(text, publicKeys);
  if (!checked.ok) {
    throw new Error(
      checked.reason === 'unsigned'
        ? 'The launcher update is not signed by Revive.'
        : 'The launcher update is not readable.',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(checked.manifest);
  } catch {
    throw new Error('The launcher update is not readable.');
  }
  return validateLauncherManifest(parsed);
}

/** The RELEASES line Squirrel expects for a full package: upper-case SHA-1, file name, size. */
export function releasesLine(pkg: LauncherManifest['package']): string {
  return `${pkg.sha1.toUpperCase()} ${pkg.file} ${pkg.size}`;
}

export interface LauncherFeedOptions {
  /** The feed folder, e.g. https://launcher.revivefps.com/updates/win32/x64 */
  baseUrl: string;
  publicKeys: readonly string[];
  /** The launcher's userData folder. */
  stateDir: string;
  fetch?: typeof fetch;
  checkTimeoutMs?: number;
  downloadTimeoutMs?: number;
}

/** What Squirrel may install: a folder with a checked package and its RELEASES, or nothing newer than this launcher. */
export type PreparedUpdate =
  { kind: 'current'; version: string } | { kind: 'ready'; version: string; dir: string };

export class LauncherFeed {
  private readonly fetch: typeof fetch;
  private readonly baseUrl: string;
  private readonly dir: string;

  constructor(private readonly options: LauncherFeedOptions) {
    this.fetch = options.fetch ?? fetch;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.dir = path.join(options.stateDir, DOWNLOAD_DIR);
  }

  /** The signed release on the feed (throws when it is missing or does not check out). */
  async latest(): Promise<LauncherManifest> {
    const response = await this.fetch(`${this.baseUrl}/${LAUNCHER_MANIFEST}`, {
      signal: AbortSignal.timeout(this.options.checkTimeoutMs ?? 60_000),
      redirect: 'error',
    });
    // The feed answers 403 for a file it does not have.
    if (!response.ok)
      throw new Error(`The update server answered ${response.status} for the launcher release.`);
    return openLauncherEnvelope(await response.text(), this.options.publicKeys);
  }

  /**
   * Finds the signed release and, when it is newer than `currentVersion`, downloads and checks its package and writes
   * the folder to hand Squirrel. `onDownloading` is called when a download starts (not for a package already here).
   */
  async prepare(currentVersion: string, onDownloading: () => void = () => {}): Promise<PreparedUpdate> {
    const manifest = await this.latest();
    if (compareVersions(manifest.version, currentVersion) <= 0) {
      await this.clear();
      return { kind: 'current', version: manifest.version };
    }
    const pkg = manifest.package;
    const target = path.join(this.dir, pkg.file);
    if (!(await this.matches(target, pkg))) {
      // Only one release at a time: an older download or a broken one goes.
      await this.clear();
      await fs.mkdir(this.dir, { recursive: true });
      onDownloading();
      await this.download(pkg, target);
    }
    await fs.writeFile(path.join(this.dir, 'RELEASES'), `${releasesLine(pkg)}\r\n`);
    return { kind: 'ready', version: manifest.version, dir: this.dir };
  }

  /** Removes the download folder (Squirrel keeps its own copy of a package it took). */
  async clear(): Promise<void> {
    await fs.rm(this.dir, { recursive: true, force: true });
  }

  private async matches(file: string, pkg: LauncherManifest['package']): Promise<boolean> {
    try {
      if ((await fs.stat(file)).size !== pkg.size) return false;
      const sha256 = createHash('sha256');
      const sha1 = createHash('sha1');
      for await (const chunk of createReadStream(file)) {
        sha256.update(chunk as Buffer);
        sha1.update(chunk as Buffer);
      }
      return sha256.digest('hex') === pkg.sha256 && sha1.digest('hex') === pkg.sha1;
    } catch {
      return false;
    }
  }

  private async download(pkg: LauncherManifest['package'], target: string) {
    const response = await this.fetch(`${this.baseUrl}/${encodeURIComponent(pkg.file)}`, {
      signal: AbortSignal.timeout(this.options.downloadTimeoutMs ?? 15 * 60_000),
      redirect: 'error',
    });
    if (!response.ok || !response.body)
      throw new Error(`The update server answered ${response.status} for the launcher package.`);
    const hashes: Hash[] = [createHash('sha256'), createHash('sha1')];
    let size = 0;
    const check = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        // More bytes than the manifest says: stop at once.
        if (size > pkg.size)
          return callback(new Error('The launcher package is larger than the release says.'));
        for (const h of hashes) h.update(chunk);
        callback(null, chunk);
      },
    });
    const part = `${target}.part`;
    try {
      await pipeline(
        Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>),
        check,
        createWriteStream(part),
      );
      const [sha256, sha1] = hashes.map((h) => h.digest('hex'));
      if (size !== pkg.size || sha256 !== pkg.sha256 || sha1 !== pkg.sha1) {
        throw new Error('The launcher package does not match the signed release.');
      }
      await fs.rename(part, target);
    } catch (error) {
      await fs.rm(part, { force: true });
      throw error;
    }
  }
}
