import fs from 'node:fs/promises';
import path from 'node:path';
import type { GameInstall, InstallSource } from '../shared/api';
import { readRegistryValue } from './registry';
import { parseVdf, vdfGet, vdfObject, vdfString } from './vdf';

export const GAME_EXE = 'Titanfall2.exe';
export const STEAM_APP_ID = '1237970';

/** EA app and Origin installs record their folder here (verified on an EA app install, 2026-11-22). */
const EA_KEYS = ['HKLM\\SOFTWARE\\Respawn\\Titanfall2', 'HKLM\\SOFTWARE\\WOW6432Node\\Respawn\\Titanfall2'];
const STEAM_KEYS: [string, string][] = [
  ['HKCU\\Software\\Valve\\Steam', 'SteamPath'],
  ['HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'],
  ['HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath'],
];

export interface DetectDeps {
  readRegistry(key: string, valueName: string): Promise<string | null>;
  readText(file: string): Promise<string | null>;
  exists(file: string): Promise<boolean>;
}

const defaultDeps: DetectDeps = {
  readRegistry: readRegistryValue,
  readText: (file) => fs.readFile(file, 'utf8').catch(() => null),
  exists: (file) =>
    fs.access(file).then(
      () => true,
      () => false,
    ),
};

/** Normalizes a folder path for comparisons: resolved, no trailing separator, case-folded on Windows. */
export function pathKey(dir: string): string {
  const resolved = path.resolve(dir).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export async function isGameDir(
  dir: string,
  deps: Pick<DetectDeps, 'exists'> = defaultDeps,
): Promise<boolean> {
  return path.isAbsolute(dir) && deps.exists(path.join(dir, GAME_EXE));
}

/** Steam library folders that list Titanfall 2, with the game folder inside each. */
export async function steamGameDirs(steamRoot: string, deps: DetectDeps): Promise<string[]> {
  const libraries = new Set<string>([path.normalize(steamRoot)]);
  const text = await deps.readText(path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'));
  if (text) {
    const folders = vdfObject(vdfGet(parseVdf(text), 'libraryfolders'));
    for (const entry of Object.values(folders ?? {})) {
      const lib = vdfString(vdfGet(vdfObject(entry), 'path'));
      if (lib) libraries.add(path.normalize(lib));
    }
  }
  const dirs: string[] = [];
  for (const lib of libraries) {
    const manifest = await deps.readText(path.join(lib, 'steamapps', `appmanifest_${STEAM_APP_ID}.acf`));
    if (manifest === null) continue;
    const installDir = vdfString(vdfGet(vdfObject(vdfGet(parseVdf(manifest), 'AppState')), 'installdir'));
    dirs.push(path.join(lib, 'steamapps', 'common', installDir || 'Titanfall2'));
  }
  return dirs;
}

/** Finds Titanfall 2 installs from the EA app (registry) and Steam (library folders). Only folders that exist. */
export async function detectInstalls(deps: DetectDeps = defaultDeps): Promise<GameInstall[]> {
  const found = new Map<string, GameInstall>();
  const add = async (dir: string, source: InstallSource) => {
    const key = pathKey(dir);
    if (found.has(key) || !(await isGameDir(dir, deps))) return;
    found.set(key, { dir: path.resolve(dir), source });
  };

  // Steam first: a Steam copy can also write the Respawn registry key, and it should show as Steam.
  const steamRoots = new Set<string>();
  for (const [key, value] of STEAM_KEYS) {
    const root = await deps.readRegistry(key, value);
    if (root) steamRoots.add(path.normalize(root));
  }
  for (const root of steamRoots) {
    for (const dir of await steamGameDirs(root, deps)) await add(dir, 'steam');
  }
  for (const key of EA_KEYS) {
    const dir = await deps.readRegistry(key, 'Install Dir');
    if (dir) await add(dir, 'ea');
  }
  return [...found.values()];
}
