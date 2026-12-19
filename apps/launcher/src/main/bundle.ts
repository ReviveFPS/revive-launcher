import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { BundleInfo } from '../shared/api';

/**
 * One file of the client. `path` is relative to its target, with forward slashes. Targets: root (the game folder),
 * profile (Revive mode's profile folder) and eaProfile (EA mode's, with -vanilla; client 0.2.0 on).
 */
export interface BundleFile {
  target: 'root' | 'profile' | 'eaProfile';
  path: string;
  sha256: string;
  size: number;
}

/**
 * A client manifest: written by scripts/stage-client.mjs (client/manifest.json, a client built into the launcher for
 * local tests) and published, signed, on the client feed (scripts/release-client.mjs, clientfeed.ts).
 * Schema 2 has a release version ("0.2.0") and the content fingerprint; schema 1 (before client releases) had only
 * the fingerprint, in `version`. validateManifest gives both schemas the same shape.
 */
export interface BundleManifest {
  schema: 1 | 2;
  placeholder?: boolean;
  /** The client's release version, e.g. "0.2.0"; for schema 1, the fingerprint. */
  version: string;
  /** Content hash of all files (16 hex): changes whenever any file changes. */
  fingerprint: string;
  profile: string;
  /** EA mode's profile folder (R2ReviveEA); missing in clients without an EA mode. */
  eaProfile?: string;
  gateway: string;
  r2revive: { commit: string };
  northstar: { version: string };
  createdAt: string;
  files: BundleFile[];
}

/** A client the installer can copy from: its manifest and where each file's bytes are. */
export interface ClientSource {
  manifest: BundleManifest;
  /** Where the installer reads a file from; checked against its sha256 before it is copied. */
  pathOf(file: BundleFile): string;
}

/** A client built into the launcher (local test builds; releases get the client from the feed). */
export interface Bundle extends ClientSource {
  dir: string;
}

export const CLIENT_VERSION = /^\d+\.\d+\.\d+$/;

/** A relative path that cannot leave its target folder. */
export function isSafeRelativePath(p: string): boolean {
  if (!p || p.includes('\\') || p.startsWith('/') || /^[a-zA-Z]:/.test(p)) return false;
  return p.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

export function validateManifest(value: unknown): BundleManifest {
  const m = value as Partial<BundleManifest> | null;
  if (!m || (m.schema !== 1 && m.schema !== 2) || typeof m.version !== 'string' || !Array.isArray(m.files)) {
    throw new Error('Unsupported client manifest');
  }
  const fingerprint = m.schema === 1 ? m.version : m.fingerprint;
  if (typeof fingerprint !== 'string' || fingerprint === '')
    throw new Error('Client manifest has no fingerprint');
  if (m.schema === 2 && !m.placeholder && !CLIENT_VERSION.test(m.version)) {
    throw new Error(`Bad client version in manifest: ${m.version}`);
  }
  const isFolderName = (name: unknown) =>
    typeof name === 'string' && isSafeRelativePath(name) && !name.includes('/');
  if (!isFolderName(m.profile)) throw new Error('Bad profile name in client manifest');
  if (m.eaProfile !== undefined && (!isFolderName(m.eaProfile) || m.eaProfile === m.profile)) {
    throw new Error('Bad EA profile name in client manifest');
  }
  for (const f of m.files) {
    if (
      (f.target !== 'root' && f.target !== 'profile' && (f.target !== 'eaProfile' || !m.eaProfile)) ||
      !isSafeRelativePath(f.path) ||
      !/^[0-9a-f]{64}$/.test(f.sha256) ||
      !Number.isInteger(f.size) ||
      f.size < 0
    ) {
      throw new Error(`Bad file entry in client manifest: ${JSON.stringify(f)}`);
    }
  }
  return { ...(m as BundleManifest), fingerprint };
}

export function bundleSourcePath(dir: string, file: BundleFile): string {
  return path.join(dir, 'files', file.target, ...file.path.split('/'));
}

/** Loads the client built into the launcher from `dir`. Null when there is none or it is a placeholder (releases). */
export async function loadBundle(dir: string): Promise<Bundle | null> {
  let text: string;
  try {
    text = await fs.readFile(path.join(dir, 'manifest.json'), 'utf8');
  } catch {
    return null;
  }
  const manifest = validateManifest(JSON.parse(text));
  if (manifest.placeholder) return null;
  return { dir, manifest, pathOf: (file) => bundleSourcePath(dir, file) };
}

export function bundleInfo(manifest: BundleManifest, source: BundleInfo['source']): BundleInfo {
  return {
    version: manifest.version,
    fingerprint: manifest.fingerprint,
    r2revive: manifest.r2revive.commit,
    northstar: manifest.northstar.version,
    gateway: manifest.gateway,
    source,
  };
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}
