import { execFile } from 'node:child_process';

/**
 * Reads one value out of `reg query <key> /v <name>` output. A value line looks like
 * `    Install Dir    REG_SZ    C:\Program Files\EA Games\Titanfall2\` (fields separated by four spaces).
 */
export function parseRegQueryValue(output: string, valueName: string): string | null {
  const wanted = valueName.toLowerCase();
  for (const line of output.split(/\r?\n/)) {
    const match = /^ {4}(.+?) {4}(REG_[A-Z_]+) {4}(.*)$/.exec(line);
    if (match && match[1]!.toLowerCase() === wanted) {
      const value = match[3]!.trim();
      return value === '' ? null : value;
    }
  }
  return null;
}

/** Reads a registry value with reg.exe (no native module). Resolves null when the key or value is missing. */
export function readRegistryValue(key: string, valueName: string): Promise<string | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      'reg',
      ['query', key, '/v', valueName],
      { windowsHide: true, timeout: 5000 },
      (error, stdout) => {
        resolve(error ? null : parseRegQueryValue(stdout, valueName));
      },
    );
  });
}
