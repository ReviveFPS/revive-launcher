import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * The EA app installs Titanfall 2 under C:\Program Files, where Windows lets only administrators change files: the
 * launcher cannot add the client there, and the game cannot write its logs. Steam's folder lets every user change
 * files, so only EA app copies (and folders made read-only by hand) need this.
 */

export type GrantResult = { ok: true } | { ok: false; error: string };

/** Whether this process can create a file in `dir` (a probe file, removed right away). */
export async function canWrite(dir: string): Promise<boolean> {
  const probe = path.join(dir, `.revive-write-test-${process.pid}`);
  try {
    await fs.writeFile(probe, '');
    await fs.rm(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** PowerShell exits with this when Windows did not elevate (the player chose No, or has no administrator password). */
const NOT_ELEVATED = 1223;

/**
 * A PowerShell script that gives the account running it Modify on `dir` and everything in it: it reads the account's
 * SID first, then runs icacls as administrator (Windows asks to confirm). The SID, not the name, so the right account
 * gets the permission even when another account's administrator password approves the prompt.
 */
export function grantScript(dir: string): string {
  // A drive root keeps its backslash ("D:\") and would escape icacls' closing quote.
  const target = dir.endsWith('\\') ? `${dir}.` : dir;
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    `$dir = '${target.replace(/'/g, "''")}'`,
    // (OI)(CI)M: Modify, inherited by every file and folder inside, existing ones included. A path holds no double quote.
    '$arguments = "`"$dir`" /grant *${sid}:(OI)(CI)M /Q"',
    'try {',
    '  $p = Start-Process -FilePath "$env:SystemRoot\\System32\\icacls.exe" -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -Wait -PassThru',
    '} catch {',
    `  exit ${NOT_ELEVATED}`,
    '}',
    'exit $p.ExitCode',
  ].join('\r\n');
}

function runPowerShell(script: string): Promise<number> {
  const exe = path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    execFile(
      exe,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      // The Windows prompt waits for the player; give up after ten minutes.
      { windowsHide: true, timeout: 10 * 60 * 1000 },
      (error) => {
        if (!error) return resolve(0);
        const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
        resolve(typeof code === 'number' ? code : -1);
      },
    );
  });
}

/**
 * Lets this Windows account change files in `dir` and everything in it, after Windows asks the player to confirm. Always
 * asks: the folder itself may be writable while a folder inside it is not.
 */
export async function grantFolderAccess(dir: string): Promise<GrantResult> {
  if (process.platform !== 'win32') return { ok: false, error: `Revive can't write to ${dir}.` };
  const code = await runPowerShell(grantScript(dir));
  if (code === NOT_ELEVATED) {
    return {
      ok: false,
      error:
        'Windows did not give permission. Click Allow access again and choose Yes. If Windows asks for a password, someone with an administrator account on this PC has to enter it.',
    };
  }
  if (code !== 0) {
    return {
      ok: false,
      error: `Windows could not change the folder's permissions (icacls exit code ${code}).`,
    };
  }
  if (!(await canWrite(dir))) {
    return {
      ok: false,
      error:
        'Revive still can’t write to the game folder. In the EA app, move Titanfall 2 out of Program Files (Settings, Downloads), then choose the new folder here.',
    };
  }
  return { ok: true };
}
