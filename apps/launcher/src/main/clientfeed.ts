import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { createGunzip } from 'node:zlib';
import { validateManifest, type BundleFile, type BundleManifest, type ClientSource } from './bundle';
import { checkEnvelope } from './envelope';

// The client feed: Revive client releases, published apart from the launcher by scripts/release-client.mjs
// and served at https://launcher.revivefps.com/client/:
//   current.json                 the release players should have: a signed envelope (scripts/lib/clientsign.mjs)
//   releases/<version>.json      every release's envelope, kept for rolling back
//   files/<sha256>.gz            each file's content, gzipped, named by the SHA-256 of the unzipped bytes
// The launcher checks the signature against the keys it carries (clientkeys.ts) before trusting anything in the
// manifest, and checks every downloaded file's size and SHA-256 before the installer may copy it.

/** What the launcher saves of the feed (in its userData folder), so a start without internet still knows the client. */
const SAVED_ENVELOPE = 'client-current.json';
const DOWNLOAD_DIR = 'client-download';
const PARALLEL_DOWNLOADS = 4;
const ATTEMPTS = 3;
const TIMEOUT_MS = 30_000;

/** Checks the envelope's signature against `publicKeys` and returns the manifest inside; throws when it does not hold. */
export function openEnvelope(text: string, publicKeys: readonly string[]): BundleManifest {
  const checked = checkEnvelope(text, publicKeys);
  if (!checked.ok) {
    throw new Error(
      checked.reason === 'unreadable'
        ? 'The client update is not readable.'
        : checked.reason === 'format'
          ? 'The client update is in a format this launcher does not know. Update the launcher.'
          : 'The client update is not signed by Revive.',
    );
  }
  const manifest = validateManifest(JSON.parse(checked.manifest));
  if (manifest.schema !== 2 || manifest.placeholder)
    throw new Error('The client update has no client in it.');
  return manifest;
}

export interface ClientFeedOptions {
  /** e.g. https://launcher.revivefps.com/client */
  baseUrl: string;
  publicKeys: readonly string[];
  /** The launcher's userData folder. */
  stateDir: string;
  fetch?: typeof fetch;
}

export interface Download {
  source: ClientSource;
  /** Removes the downloaded files (after installing, or when giving up). */
  dispose(): Promise<void>;
}

export class ClientFeed {
  private readonly fetch: typeof fetch;
  private readonly baseUrl: string;

  constructor(private readonly options: ClientFeedOptions) {
    this.fetch = options.fetch ?? fetch;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
  }

  /**
   * The release players should have now. Saved after its signature checked out, for starts without internet.
   * `timeoutMs`: shorter for the check right before Play, so a slow connection delays the game only briefly.
   */
  async latest(timeoutMs = TIMEOUT_MS): Promise<BundleManifest> {
    const response = await this.fetch(`${this.baseUrl}/current.json`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`The update server answered ${response.status}.`);
    const text = await response.text();
    const manifest = openEnvelope(text, this.options.publicKeys);
    const file = path.join(this.options.stateDir, SAVED_ENVELOPE);
    await fs.mkdir(this.options.stateDir, { recursive: true });
    await fs.writeFile(`${file}.tmp`, text);
    await fs.rename(`${file}.tmp`, file);
    return manifest;
  }

  /** The last release the feed gave (checked again), or null. */
  async saved(): Promise<BundleManifest | null> {
    try {
      const text = await fs.readFile(path.join(this.options.stateDir, SAVED_ENVELOPE), 'utf8');
      return openEnvelope(text, this.options.publicKeys);
    } catch {
      return null;
    }
  }

  /**
   * Downloads `files` of `manifest` into a fresh folder; `onProgress` gets unzipped bytes so far and the total. The
   * returned source serves exactly those files, each checked for size and SHA-256.
   */
  async download(
    manifest: BundleManifest,
    files: readonly BundleFile[],
    onProgress: (done: number, total: number) => void,
  ): Promise<Download> {
    const dir = path.join(this.options.stateDir, DOWNLOAD_DIR);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    const dispose = () => fs.rm(dir, { recursive: true, force: true });

    // One download per distinct content (several files can share it).
    const unique = [...new Map(files.map((f) => [f.sha256, f])).values()];
    const total = unique.reduce((sum, f) => sum + f.size, 0);
    let done = 0;
    onProgress(0, total);
    const queue = [...unique];
    const worker = async () => {
      for (let file = queue.shift(); file; file = queue.shift()) {
        await this.fetchFile(dir, file, (bytes) => {
          done += bytes;
          onProgress(done, total);
        });
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(PARALLEL_DOWNLOADS, unique.length) }, worker));
    } catch (error) {
      await dispose();
      throw error;
    }
    return {
      source: { manifest, pathOf: (file) => path.join(dir, file.sha256) },
      dispose,
    };
  }

  private async fetchFile(dir: string, file: BundleFile, progress: (bytes: number) => void) {
    let lastError: unknown;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      let counted = 0;
      try {
        await this.fetchOnce(dir, file, (bytes) => {
          counted += bytes;
          progress(bytes);
        });
        return;
      } catch (error) {
        lastError = error;
        progress(-counted); // this attempt's bytes start over
      }
    }
    throw new Error(`Downloading ${file.path} failed: ${(lastError as Error)?.message ?? lastError}`);
  }

  private async fetchOnce(dir: string, file: BundleFile, progress: (bytes: number) => void) {
    const response = await this.fetch(`${this.baseUrl}/files/${file.sha256}.gz`, {
      signal: AbortSignal.timeout(10 * TIMEOUT_MS),
    });
    if (!response.ok || !response.body) throw new Error(`the update server answered ${response.status}`);
    const hash = createHash('sha256');
    let size = 0;
    const check = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        // More bytes than the manifest says: stop at once (also against a file that unzips to gigabytes).
        if (size > file.size) return callback(new Error('the file is larger than it should be'));
        hash.update(chunk);
        progress(chunk.length);
        callback(null, chunk);
      },
    });
    const part = path.join(dir, `${file.sha256}.part`);
    await pipeline(
      Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>),
      createGunzip(),
      check,
      createWriteStream(part),
    );
    if (size !== file.size || hash.digest('hex') !== file.sha256) {
      await fs.rm(part, { force: true });
      throw new Error('the file did not match the release');
    }
    await fs.rename(part, path.join(dir, file.sha256));
  }
}
