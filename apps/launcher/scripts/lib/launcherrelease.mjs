// Helpers for launcher releases. GitHub Actions builds and stages a launcher (scripts/stage-launcher.mjs); it is
// signed and published by hand (scripts/publish-launcher.mjs). The launcher installs an update only when the signed
// manifest beside RELEASES on the feed (updates/win32/x64/launcher.json) checks out against a key it carries
// (src/main/launcherkeys.ts) and the package matches it (src/main/launcherfeed.ts). The manifest is signed with the
// same envelope as client releases (clientsign.mjs) but by its own key, and it names its kind.
import { createHash, createPublicKey } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { keyIdOf } from './clientsign.mjs';

export const LAUNCHER_MANIFEST = 'launcher.json';
export const LAUNCHER_MANIFEST_KIND = 'revive-launcher';
export const FEED_PREFIX = 'updates/win32/x64';
export const PUBLIC_FEED = 'https://launcher.revivefps.com/updates/win32/x64';
export const STAGING_PREFIX = 'staging/launcher';
export const STAGED_RECORD = 'staged.json';
export const STAGED_KIND = 'revive-launcher-staged';
export const SETUP_FILE = 'ReviveFPS-Setup.exe';
const VERSION = /^\d+\.\d+\.\d+$/;
const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export const packageFileOf = (version) => `ReviveFPS-${version}-full.nupkg`;

/** -1, 0 or 1 for two x.y.z versions. */
export function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** SHA-256, SHA-1 and size of a file, streamed. */
export async function hashFile(file) {
  const sha256 = createHash('sha256');
  const sha1 = createHash('sha1');
  let size = 0;
  for await (const chunk of fs.createReadStream(file)) {
    sha256.update(chunk);
    sha1.update(chunk);
    size += chunk.length;
  }
  return { size, sha256: sha256.digest('hex'), sha1: sha1.digest('hex') };
}

/** Squirrel's RELEASES: one `SHA1 file size` line per package (the file may start with a BOM). */
export function parseReleases(text) {
  return text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = /^([0-9a-fA-F]{40})\s+(\S+)\s+(\d+)$/.exec(line);
      if (!match) throw new Error(`RELEASES has a line Squirrel would not read: "${line}"`);
      return { sha1: match[1].toLowerCase(), file: match[2], size: Number(match[3]) };
    });
}

/**
 * Checks a launcher build (the package, the installer and RELEASES in `dir`, from `electron-forge make` or downloaded
 * from staging): the package is `version`, carries no client (releases get it from the client feed) and is the only
 * one RELEASES lists. Returns the package for the manifest and every file's size and SHA-256 for staged.json.
 */
export async function checkBuild(dir, version) {
  const pkgFile = packageFileOf(version);
  const names = [pkgFile, SETUP_FILE, 'RELEASES'];
  for (const name of names) {
    if (!fs.existsSync(path.join(dir, name))) throw new Error(`${name} is missing`);
  }

  const inside = unzipSync(fs.readFileSync(path.join(dir, pkgFile)), {
    filter: (f) => f.name === 'ReviveFPS.nuspec' || f.name === 'lib/net45/resources/client/manifest.json',
  });
  const nuspec = Buffer.from(inside['ReviveFPS.nuspec'] ?? []).toString('utf8');
  if (!nuspec.includes(`<version>${version}</version>`))
    throw new Error(`${pkgFile} is not version ${version}`);
  const client = inside['lib/net45/resources/client/manifest.json'];
  if (!client || JSON.parse(Buffer.from(client).toString('utf8')).placeholder !== true) {
    throw new Error(
      `${pkgFile} has a client built in, for local tests only (releases run "pnpm stage-client --placeholder" first)`,
    );
  }

  const hashes = {};
  for (const name of names) hashes[name] = await hashFile(path.join(dir, name));
  const pkg = { file: pkgFile, ...hashes[pkgFile] };
  const releases = parseReleases(fs.readFileSync(path.join(dir, 'RELEASES'), 'utf8'));
  if (
    releases.length !== 1 ||
    releases[0].file !== pkgFile ||
    releases[0].sha1 !== pkg.sha1 ||
    releases[0].size !== pkg.size
  ) {
    throw new Error(`RELEASES does not list exactly ${pkgFile} as built`);
  }
  const files = Object.fromEntries(
    names.map((name) => [name, { size: hashes[name].size, sha256: hashes[name].sha256 }]),
  );
  return { pkg, files };
}

/** staged.json: what CI staged, kept both beside the files and as the run's artifact launcher-<version>. */
export function stagedRecordText({ version, commit, run, files }) {
  return `${JSON.stringify({ kind: STAGED_KIND, schema: 1, version, commit, run, files }, null, 2)}\n`;
}

export function parseStagedRecord(text) {
  const record = JSON.parse(text);
  const files = Object.entries(record?.files ?? {});
  if (
    record?.kind !== STAGED_KIND ||
    record.schema !== 1 ||
    !VERSION.test(record.version) ||
    !COMMIT.test(record.commit) ||
    files.length !== 3 ||
    !files.every(
      ([name, f]) => /^[\w.-]+$/.test(name) && Number.isSafeInteger(f?.size) && SHA256.test(f?.sha256),
    )
  ) {
    throw new Error('staged.json is not a launcher build this script understands');
  }
  return record;
}

/** True when two `files` maps (checkBuild, staged.json) name the same files with the same sizes and hashes. */
export function sameFiles(a, b) {
  const names = Object.keys(a).sort();
  if (names.join('\n') !== Object.keys(b).sort().join('\n')) return false;
  return names.every((name) => a[name].size === b[name].size && a[name].sha256 === b[name].sha256);
}

/** The manifest text to sign (the launcher reads exactly these fields; launcherfeed.ts validateLauncherManifest). */
export function launcherManifestText({ version, commit, pkg }) {
  if (!VERSION.test(version)) throw new Error(`the launcher version must look like 0.1.15, not "${version}"`);
  if (pkg.file !== packageFileOf(version)) throw new Error(`unexpected package name ${pkg.file}`);
  const manifest = {
    kind: LAUNCHER_MANIFEST_KIND,
    schema: 1,
    version,
    ...(commit ? { commit } : {}),
    package: { file: pkg.file, size: pkg.size, sha256: pkg.sha256, sha1: pkg.sha1 },
  };
  return JSON.stringify(manifest);
}

/** Version and commit of a signed launcher envelope, without checking the signature (for "already released"). */
export function envelopeRelease(text) {
  const manifest = JSON.parse(JSON.parse(text).manifest);
  if (manifest?.kind !== LAUNCHER_MANIFEST_KIND || !VERSION.test(manifest.version)) {
    throw new Error('the feed has a launcher.json this script does not understand');
  }
  return {
    version: manifest.version,
    commit: typeof manifest.commit === 'string' ? manifest.commit : undefined,
  };
}

/**
 * The text of a version's GitHub release. It links to the installer on the feed instead of attaching a copy, so there
 * is one download. `changes` is `git log --oneline` since `liveVersion`.
 */
export function releaseNotesText({ liveVersion, changes }) {
  const lines = [
    `**[Download the installer](${PUBLIC_FEED}/${SETUP_FILE})** (Windows, always the newest version)`,
    '',
    'You need an owned and installed copy of Titanfall 2. An installed launcher updates itself.',
  ];
  if (liveVersion && changes) {
    lines.push('', `## Changes since ${liveVersion}`, '');
    // Package names like @types/node go in code, or GitHub reads them as a mention of somebody.
    for (const change of changes.split('\n')) lines.push(`- ${change.replace(/(^|\s)(@\S+)/g, '$1`$2`')}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Key ids of the public keys listed in src/main/launcherkeys.ts (read as text: the scripts cannot load TypeScript). */
export function launcherKeyIds(sourceText) {
  const pems = sourceText.match(/-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/g) ?? [];
  return pems.map((pem) => keyIdOf(createPublicKey(pem)));
}
