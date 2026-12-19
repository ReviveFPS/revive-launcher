import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fixInstalledAppIcon } from '../src/main/appicon';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

/** A Squirrel install: <root>\Update.exe, <root>\app.ico, <root>\app-0.1.19\ReviveFPS.exe and its icon. */
async function install(options: { squirrel?: boolean; appIco?: string } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'revive-appicon-'));
  dirs.push(root);
  const appDir = path.join(root, 'app-0.1.19');
  await fs.mkdir(path.join(appDir, 'resources'), { recursive: true });
  const exe = path.join(appDir, 'ReviveFPS.exe');
  const icon = path.join(appDir, 'resources', 'icon.ico');
  await fs.writeFile(exe, 'exe');
  await fs.writeFile(icon, 'revive icon');
  if (options.squirrel !== false) await fs.writeFile(path.join(root, 'Update.exe'), 'squirrel');
  if (options.appIco !== undefined) await fs.writeFile(path.join(root, 'app.ico'), options.appIco);
  return { root, exe, icon, appIco: path.join(root, 'app.ico') };
}

describe('the icon in Settings > Installed apps', () => {
  it('replaces the Electron icon Squirrel saved, once', async () => {
    const i = await install({ appIco: 'electron icon' });
    expect(await fixInstalledAppIcon(i.exe, i.icon)).toBe(true);
    expect(await fs.readFile(i.appIco, 'utf8')).toBe('revive icon');
    expect(await fixInstalledAppIcon(i.exe, i.icon)).toBe(false);
  });

  it('writes it when Squirrel saved none (its download failed)', async () => {
    const i = await install();
    expect(await fixInstalledAppIcon(i.exe, i.icon)).toBe(true);
    expect(await fs.readFile(i.appIco, 'utf8')).toBe('revive icon');
  });

  it('leaves anything that is not a Squirrel install alone', async () => {
    const i = await install({ squirrel: false });
    expect(await fixInstalledAppIcon(i.exe, i.icon)).toBe(false);
    await expect(fs.access(i.appIco)).rejects.toThrow();
  });
});
