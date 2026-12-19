import type { ClientStatus, ClientUpdate, GameInstall, InstallSource } from '../shared/api';

export const SOURCE_LABEL: Record<InstallSource, string> = {
  ea: 'EA app',
  steam: 'Steam',
  manual: 'Chosen folder',
};

export function installLabel(install: GameInstall | null): string {
  return install ? SOURCE_LABEL[install.source] : 'Not found';
}

/** Client content versions are hashes; show a short form. */
export function shortVersion(version: string): string {
  return version.length > 14 ? version.slice(0, 14) : version;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** While a client update runs: what it is doing, for the Play screen and Settings. Null when idle. */
export function clientUpdateLabel(update: ClientUpdate): string | null {
  switch (update.phase) {
    case 'checking':
      return 'Checking for updates…';
    case 'downloading':
      return update.total > 0
        ? `Downloading ${formatBytes(update.done)} of ${formatBytes(update.total)} (${Math.floor((update.done / update.total) * 100)}%)`
        : 'Downloading…';
    case 'installing':
      return 'Installing…';
    default:
      return null;
  }
}

export function clientLabel(client: ClientStatus): string {
  switch (client.kind) {
    case 'no-install':
      return 'Waiting for Titanfall 2';
    case 'no-bundle':
      return 'Not downloaded yet';
    case 'not-installed':
      return 'Not installed';
    case 'foreign':
      return 'Another R2Revive folder';
    case 'outdated':
      return 'Update ready';
    case 'damaged':
      return `${client.missing} file${client.missing === 1 ? '' : 's'} missing`;
    case 'current':
      return `Up to date · ${shortVersion(client.installedVersion)}`;
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
