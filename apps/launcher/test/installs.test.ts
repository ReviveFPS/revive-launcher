import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectInstalls, type DetectDeps } from '../src/main/installs';
import { fakeGameDir, tempDir, writeFile } from './helpers';

function deps(registry: Record<string, string>): DetectDeps {
  return {
    readRegistry: async (key, value) => registry[`${key}|${value}`] ?? null,
    readText: async (file) => {
      const fs = await import('node:fs/promises');
      return fs.readFile(file, 'utf8').catch(() => null);
    },
    exists: async (file) => {
      const fs = await import('node:fs/promises');
      return fs.access(file).then(
        () => true,
        () => false,
      );
    },
  };
}

const vdfPath = (p: string) => p.replace(/\\/g, '\\\\');

describe('detectInstalls', () => {
  it('finds the EA app install from the registry', async () => {
    const game = await fakeGameDir();
    const found = await detectInstalls(
      deps({ 'HKLM\\SOFTWARE\\Respawn\\Titanfall2|Install Dir': `${game}${path.sep}` }),
    );
    expect(found).toEqual([{ dir: path.resolve(game), source: 'ea' }]);
  });

  it('ignores a registry entry whose folder has no Titanfall2.exe', async () => {
    const empty = await tempDir('empty');
    expect(await detectInstalls(deps({ 'HKLM\\SOFTWARE\\Respawn\\Titanfall2|Install Dir': empty }))).toEqual(
      [],
    );
  });

  it('finds a Steam copy in a second library and labels it Steam even if the Respawn key points there too', async () => {
    const steam = await tempDir('steam');
    const library = await tempDir('library');
    await writeFile(
      path.join(steam, 'steamapps', 'libraryfolders.vdf'),
      `"libraryfolders" { "0" { "path" "${vdfPath(steam)}" } "1" { "path" "${vdfPath(library)}" } }`,
    );
    await writeFile(
      path.join(library, 'steamapps', 'appmanifest_1237970.acf'),
      '"AppState" { "appid" "1237970" "installdir" "Titanfall2" }',
    );
    const game = path.join(library, 'steamapps', 'common', 'Titanfall2');
    await writeFile(path.join(game, 'Titanfall2.exe'), 'x');

    const found = await detectInstalls(
      deps({
        'HKCU\\Software\\Valve\\Steam|SteamPath': steam,
        'HKLM\\SOFTWARE\\Respawn\\Titanfall2|Install Dir': game,
      }),
    );
    expect(found).toEqual([{ dir: path.resolve(game), source: 'steam' }]);
  });

  it('lists both when the EA app and Steam installs differ', async () => {
    const eaGame = await fakeGameDir();
    const steam = await tempDir('steam');
    await writeFile(
      path.join(steam, 'steamapps', 'appmanifest_1237970.acf'),
      '"AppState" { "installdir" "Titanfall2" }',
    );
    const steamGame = path.join(steam, 'steamapps', 'common', 'Titanfall2');
    await writeFile(path.join(steamGame, 'Titanfall2.exe'), 'x');
    const found = await detectInstalls(
      deps({
        'HKCU\\Software\\Valve\\Steam|SteamPath': steam,
        'HKLM\\SOFTWARE\\WOW6432Node\\Respawn\\Titanfall2|Install Dir': eaGame,
      }),
    );
    expect(found.map((f) => f.source)).toEqual(['steam', 'ea']);
  });
});
