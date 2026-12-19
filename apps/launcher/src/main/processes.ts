import { execFile } from 'node:child_process';

/** Process names that mean Titanfall 2 is running: R2Revive's launcher hosts the game in its own process. */
export const GAME_PROCESS_NAMES = ['r2revivelauncher.exe', 'titanfall2.exe'];

/** Parses `tasklist /fo csv /nh` output into lowercase image names. */
export function parseTasklistCsv(output: string): string[] {
  const names: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^"([^"]+)"/.exec(line.trim());
    if (match) names.push(match[1]!.toLowerCase());
  }
  return names;
}

export function listProcessNames(): Promise<string[]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, timeout: 10000 }, (error, stdout) => {
      resolve(error ? [] : parseTasklistCsv(stdout));
    });
  });
}

export async function isGameRunning(list: () => Promise<string[]> = listProcessNames): Promise<boolean> {
  const names = await list();
  return names.some((name) => GAME_PROCESS_NAMES.includes(name));
}
