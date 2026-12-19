import fs from 'node:fs/promises';
import path from 'node:path';
import type { ClientStatus, InstallOutcome } from '../shared/api';
import { sha256File, type BundleFile, type ClientSource } from './bundle';

/** Written last into the profile folder; its presence means the launcher manages the folder. */
export const MARKER_FILE = '.revive-launcher.json';

export interface Marker {
  managedBy: 'revive-launcher';
  /** The client version installed ("0.2.0"); launchers before client releases wrote the fingerprint here. */
  version: string;
  /** Content fingerprint of the installed client; missing in markers from before client releases. */
  fingerprint?: string;
  installedAt: string;
  /** `${target}/${path}` -> sha256 of every file the launcher installed. */
  files: Record<string, string>;
}

/** What the folder holds, by content: the fingerprint, or for old markers the version (which was the fingerprint). */
function installedFingerprint(marker: Marker): string {
  return marker.fingerprint ?? marker.version;
}

export interface InstallOptions {
  /** The player agreed to move a profile folder the launcher did not create to a dated backup. */
  allowBackup: boolean;
  isGameRunning: () => Promise<boolean>;
  now?: () => Date;
}

const fileKey = (f: Pick<BundleFile, 'target' | 'path'>) => `${f.target}/${f.path}`;

export function profileDir(gameDir: string, source: ClientSource): string {
  return path.join(gameDir, source.manifest.profile);
}

/** EA mode's profile folder (R2ReviveEA), or null for a client without an EA mode. */
export function eaProfileDir(gameDir: string, source: ClientSource): string | null {
  return source.manifest.eaProfile ? path.join(gameDir, source.manifest.eaProfile) : null;
}

function targetPath(gameDir: string, source: ClientSource, target: string, relative: string): string {
  const base =
    target === 'root'
      ? gameDir
      : target === 'eaProfile'
        ? (eaProfileDir(gameDir, source) ?? profileDir(gameDir, source))
        : profileDir(gameDir, source);
  return path.join(base, ...relative.split('/'));
}

async function exists(p: string): Promise<boolean> {
  return fs.stat(p).then(
    () => true,
    () => false,
  );
}

export async function readMarker(dir: string): Promise<Marker | null> {
  try {
    const marker = JSON.parse(await fs.readFile(path.join(dir, MARKER_FILE), 'utf8')) as Marker;
    return marker.managedBy === 'revive-launcher' && typeof marker.version === 'string' ? marker : null;
  } catch {
    return null;
  }
}

/** `R2Revive.backup-20261123-0412` (local time), the folder a foreign profile is moved to. */
export function backupDirName(profile: string, date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `${profile}.backup-${stamp}`;
}

/** `source`: the client that should be installed (the feed's latest, or the one built into a test launcher). */
export async function getClientStatus(
  gameDir: string | null,
  source: ClientSource | null,
): Promise<ClientStatus> {
  if (!gameDir) return { kind: 'no-install' };
  if (!source) return { kind: 'no-bundle' };
  const dir = profileDir(gameDir, source);
  if (!(await exists(dir))) return { kind: 'not-installed' };
  const marker = await readMarker(dir);
  if (!marker) return { kind: 'foreign' };
  if (installedFingerprint(marker) !== source.manifest.fingerprint)
    return { kind: 'outdated', installedVersion: marker.version };
  // Quick check: every file present with the right size. A full hash check runs on reinstall.
  let missing = 0;
  for (const file of source.manifest.files) {
    const stat = await fs.stat(targetPath(gameDir, source, file.target, file.path)).catch(() => null);
    if (!stat || stat.size !== file.size) missing++;
  }
  // Same content as an older launcher installed it: show the release version it is now known by.
  const installedVersion = marker.fingerprint ? marker.version : source.manifest.version;
  return missing > 0 ? { kind: 'damaged', installedVersion, missing } : { kind: 'current', installedVersion };
}

/** The files whose installed copy differs from `source` (by hash): what an install has to copy. */
export async function filesToCopy(gameDir: string, source: ClientSource): Promise<BundleFile[]> {
  const needed: BundleFile[] = [];
  for (const file of source.manifest.files) {
    const current = await sha256File(targetPath(gameDir, source, file.target, file.path)).catch(() => null);
    if (current !== file.sha256) needed.push(file);
  }
  return needed;
}

/** Windows refused to let this account change a file or folder (Program Files, a read-only folder). */
export function isAccessError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code;
  return code === 'EACCES' || code === 'EPERM';
}

/** Turns file-system errors into something a player can act on. */
export function describeInstallError(error: unknown, gameDir: string): string {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (isAccessError(error)) {
    return `Windows didn't let Revive write to the game folder (${gameDir}).`;
  }
  if (code === 'EBUSY') return 'A game file is in use. Close Titanfall 2 and try again.';
  if (code === 'ENOSPC') return 'The drive with Titanfall 2 is full.';
  return `Installing the Revive client failed: ${(error as Error)?.message ?? String(error)}`;
}

/** Copies `src` over `dest` through a temporary file, so a half-written file never replaces a good one. */
async function replaceFile(src: string, dest: string): Promise<void> {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const temp = `${dest}.revive-tmp`;
  await fs.copyFile(src, temp);
  await fs.rename(temp, dest);
}

/**
 * Installs or updates the R2Revive client: the launcher exe in the game folder and the profile folder.
 * Never deletes anything it did not install itself; a profile folder without the marker is only moved
 * aside (renamed) with the player's consent.
 */
export async function installClient(
  gameDir: string,
  source: ClientSource,
  options: InstallOptions,
): Promise<InstallOutcome> {
  try {
    if (await options.isGameRunning())
      return { ok: false, error: 'Titanfall 2 is running. Close it and try again.' };

    const dir = profileDir(gameDir, source);
    let backupDir: string | undefined;
    let previous: Marker | null = null;
    if (await exists(dir)) {
      previous = await readMarker(dir);
      if (!previous) {
        if (!options.allowBackup) return { ok: false, needsConsent: true };
        const base = backupDirName(source.manifest.profile, (options.now ?? (() => new Date()))());
        backupDir = path.join(gameDir, base);
        for (let n = 2; await exists(backupDir); n++) backupDir = path.join(gameDir, `${base}-${n}`);
        await fs.rename(dir, backupDir);
      }
    }
    await fs.mkdir(dir, { recursive: true });

    const installed: Record<string, string> = {};
    for (const file of source.manifest.files) {
      const dest = targetPath(gameDir, source, file.target, file.path);
      const current = await sha256File(dest).catch(() => null);
      if (current !== file.sha256) {
        const src = source.pathOf(file);
        const copied = await sha256File(src).catch(() => null);
        if (copied !== file.sha256)
          throw new Error(`The launcher's copy of ${file.path} is damaged or missing. Try again.`);
        await replaceFile(src, dest);
      }
      installed[fileKey(file)] = file.sha256;
    }

    // Remove files an older version installed that this version no longer has. Only files listed in the
    // previous marker are candidates, so logs, settings and anything the player added stay.
    for (const key of Object.keys(previous?.files ?? {})) {
      if (key in installed) continue;
      const slash = key.indexOf('/');
      const target = key.slice(0, slash);
      const relative = key.slice(slash + 1);
      const known =
        target === 'root' || target === 'profile' || (target === 'eaProfile' && !!source.manifest.eaProfile);
      if (known && relative && !relative.split('/').includes('..')) {
        await fs.rm(targetPath(gameDir, source, target, relative), { force: true });
      }
    }

    const marker: Marker = {
      managedBy: 'revive-launcher',
      version: source.manifest.version,
      fingerprint: source.manifest.fingerprint,
      installedAt: (options.now ?? (() => new Date()))().toISOString(),
      files: installed,
    };
    const markerPath = path.join(dir, MARKER_FILE);
    await fs.writeFile(`${markerPath}.revive-tmp`, JSON.stringify(marker, null, 2));
    await fs.rename(`${markerPath}.revive-tmp`, markerPath);
    return { ok: true, backupDir };
  } catch (error) {
    return { ok: false, error: describeInstallError(error, gameDir), accessDenied: isAccessError(error) };
  }
}
