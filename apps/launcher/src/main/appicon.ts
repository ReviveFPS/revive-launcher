import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * The icon Windows shows for Revive in Settings > Installed apps. Squirrel points the uninstall entry at
 * `%LOCALAPPDATA%\ReviveFPS\app.ico` and fills that file once, at install, from the package's `iconUrl`: Electron's
 * own icon unless a URL is set, and never again while the file exists (Squirrel.Windows
 * UpdateManager.InstallHelpers.cs). So the launcher puts its own icon there at every start; updates and older installs
 * get it too, with nothing to host.
 *
 * `execPath`: the running ReviveFPS.exe (`<root>\app-<version>\ReviveFPS.exe`). Only a Squirrel install, with
 * Update.exe in the root, is touched. Returns whether the file was written.
 */
export async function fixInstalledAppIcon(execPath: string, iconPath: string): Promise<boolean> {
  const root = path.resolve(path.dirname(execPath), '..');
  try {
    await fs.access(path.join(root, 'Update.exe'));
  } catch {
    return false;
  }
  const target = path.join(root, 'app.ico');
  const wanted = await fs.readFile(iconPath);
  const current = await fs.readFile(target).catch(() => null);
  if (current?.equals(wanted)) return false;
  const tmp = `${target}.tmp`;
  await fs.writeFile(tmp, wanted);
  await fs.rename(tmp, target);
  return true;
}
