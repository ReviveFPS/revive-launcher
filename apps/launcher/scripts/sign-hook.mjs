// Signs one file. @electron/windows-sign calls this for every signable file during `electron-forge make`: for the
// packaged app (ReviveFPS.exe, Electron's DLLs) and, through the signtool stand-in electron-winstaller gives
// Squirrel, for Squirrel.exe, the stub executables and ReviveFPS-Setup.exe. Settings come from the file named by
// REVIVE_SIGN_CONFIG, written by prepareSigning() in scripts/lib/signing.mjs.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { isClientFile, signtoolArgs } from './lib/signing.mjs';

const run = promisify(execFile);

/**
 * True when the file already has a valid signature (Microsoft's d3dcompiler_47.dll): it keeps it, as Squirrel does.
 * @param {string} signtool @param {string} file
 */
async function alreadySigned(signtool, file) {
  try {
    await run(signtool, ['verify', '/pa', '/q', file], { windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

/** @param {string} file */
export default async function signFile(file) {
  const configPath = process.env.REVIVE_SIGN_CONFIG;
  if (!configPath)
    throw new Error('sign-hook: REVIVE_SIGN_CONFIG is not set. Sign through "pnpm make" with REVIVE_SIGN.');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  /** @param {string} line */
  const note = (line) => fs.appendFileSync(config.log, `${line}\n`);

  if (isClientFile(file)) {
    note(`skip        ${file}`);
    return;
  }
  if (await alreadySigned(config.signtool, file)) {
    note(`has one     ${file}`);
    return;
  }
  if (config.mode === 'dry-run') {
    note(`would sign  ${file}`);
    return;
  }
  try {
    await run(config.signtool, signtoolArgs(config, file), {
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    const { stdout = '', stderr = '' } = /** @type {{ stdout?: string, stderr?: string }} */ (error);
    note(`FAILED      ${file}\n${stdout}${stderr}`);
    throw new Error(`signtool failed for ${file}:\n${stdout}${stderr}`, { cause: error });
  }
  note(`signed      ${file}`);
}
