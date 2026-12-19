// Code signing with Azure Artifact Signing (formerly Trusted Signing). The account comes from the release settings
// (releaseconfig.mjs).
//
// REVIVE_SIGN picks the mode for `electron-forge make` (README "Code signing"):
//   (unset)   unsigned build
//   azure     signed: needs `pnpm signing-tools`, the .NET 10 runtime and an Azure CLI sign-in
//   dry-run   every signing step runs, but the hook only lists the files in out/signing.log
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadReleaseConfig, releaseSetting } from './releaseconfig.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..', '..');

/**
 * The Artifact Signing account and its certificate profile. A dry run signs nothing, so it needs none of them.
 * @param {'azure' | 'dry-run'} mode
 */
function signingAccount(mode) {
  loadReleaseConfig();
  const setting = (/** @type {string} */ name) =>
    mode === 'azure' ? releaseSetting(name) : (process.env[name] ?? '');
  return {
    endpoint: setting('REVIVE_SIGN_ENDPOINT'),
    name: setting('REVIVE_SIGN_ACCOUNT'),
    profile: setting('REVIVE_SIGN_PROFILE'),
  };
}

/** The subject organization every signature must carry (checked by scripts/verify-build.mjs). */
export function signingPublisher() {
  loadReleaseConfig();
  return releaseSetting('REVIVE_SIGN_PUBLISHER');
}

/** Microsoft's signtool plug-in (dlib), pinned by NuGet's SHA-512. 1.0.147 and later need the .NET 10 runtime. */
export const DLIB_PACKAGE = /** @type {const} */ ({
  id: 'Microsoft.ArtifactSigning.Client',
  version: '1.0.151',
  sha512: 'BvPApD/Bxbzj2uf8qBYJ0wPoZYvAySHfrsIMZ2JkMQXy7NdTbQ81Gs71A0n/tOYOIWk3xpKY3YVZ1VtH0jcZhQ==',
});

export const TIMESTAMP_URL = 'http://timestamp.acs.microsoft.com';

/** Gitignored: the dlib from `pnpm signing-tools`, plus metadata.json and the hook's settings for each build. */
export const SIGNING_DIR = path.join(appDir, '.signing');
export const DLIB_DIR = path.join(SIGNING_DIR, `dlib-${DLIB_PACKAGE.version}`);
const DLIB_PATH = path.join(DLIB_DIR, 'Azure.CodeSigning.Dlib.dll');
const LOG_PATH = path.join(appDir, 'out', 'signing.log');

/**
 * @param {string | undefined} value REVIVE_SIGN
 * @returns {'off' | 'azure' | 'dry-run'}
 */
export function parseSignMode(value) {
  if (!value) return 'off';
  if (value === 'azure' || value === 'dry-run') return value;
  throw new Error(
    `REVIVE_SIGN must be "azure" or "dry-run" (or unset for an unsigned build), not "${value}"`,
  );
}

/**
 * True for the staged game client (resources/client/...), which is never signed: the launcher checks each client
 * file against its SHA-256 in client/manifest.json, and a signature changes the file.
 * @param {string} file
 */
export function isClientFile(file) {
  return /[\\/]resources[\\/]client[\\/]/i.test(file);
}

/**
 * The dlib's metadata.json. Only the environment and Azure CLI credentials are tried: `az login` on a PC,
 * azure/login in CI. The others either prompt in a browser for every file or wait on network probes.
 * @param {{ endpoint: string, name: string, profile: string }} account
 */
export function dlibMetadata(account) {
  return {
    Endpoint: account.endpoint,
    CodeSigningAccountName: account.name,
    CertificateProfileName: account.profile,
    ExcludeCredentials: [
      'ManagedIdentityCredential',
      'WorkloadIdentityCredential',
      'SharedTokenCacheCredential',
      'VisualStudioCredential',
      'VisualStudioCodeCredential',
      'AzurePowerShellCredential',
      'AzureDeveloperCliCredential',
      'InteractiveBrowserCredential',
    ],
  };
}

/**
 * signtool arguments for one file (the dlib README's command, plus a description).
 * @param {{ dlib: string, metadata: string, description: string }} config
 * @param {string} file
 */
export function signtoolArgs(config, file) {
  return [
    'sign',
    '/v',
    '/fd',
    'SHA256',
    '/tr',
    TIMESTAMP_URL,
    '/td',
    'SHA256',
    '/d',
    config.description,
    '/dlib',
    config.dlib,
    '/dmdf',
    config.metadata,
    file,
  ];
}

/**
 * True when `dotnet --list-runtimes` output has Microsoft.NETCore.App at `major` or later.
 * @param {string} listing
 * @param {number} major
 */
export function hasNetCoreRuntime(listing, major) {
  return [...listing.matchAll(/^Microsoft\.NETCore\.App (\d+)\./gm)].some((m) => Number(m[1]) >= major);
}

/** signtool.exe from @electron/windows-sign: Windows SDK 10.0.26100, new enough for /dlib (10.0.22621.755+). */
function bundledSigntool() {
  const entry = createRequire(import.meta.url).resolve('@electron/windows-sign');
  return path.join(path.dirname(entry), '..', 'vendor', 'signtool.exe');
}

/** @param {string} command @param {string[]} args */
function tryRun(command, args) {
  try {
    // shell: az is a .cmd on Windows, which Node only starts through a shell. The arguments are fixed.
    return execFileSync(command, args, { encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return null;
  }
}

/** @param {{ signtool: string, dlib: string }} config @param {{ name: string, profile: string }} account */
function checkAzurePrerequisites(config, account) {
  const problems = [];
  if (!fs.existsSync(config.signtool)) problems.push(`signtool.exe is missing: ${config.signtool}`);
  if (!fs.existsSync(config.dlib))
    problems.push('the Artifact Signing dlib is missing: run "pnpm signing-tools"');
  if (!hasNetCoreRuntime(tryRun('dotnet', ['--list-runtimes']) ?? '', 10))
    problems.push('the .NET 10 runtime is missing: winget install Microsoft.DotNet.Runtime.10');
  const user = tryRun('az', ['account', 'show', '--query', 'user.name', '-o', 'tsv'])?.trim();
  if (!user)
    problems.push(
      'no Azure CLI sign-in: run "az login" (winget install Microsoft.AzureCLI if az is missing)',
    );
  if (problems.length > 0) throw new Error(`REVIVE_SIGN=azure, but:\n  - ${problems.join('\n  - ')}`);
  console.log(
    `Code signing: Artifact Signing account ${account.name}, profile ${account.profile}, as ${user}`,
  );
}

/**
 * Reads REVIVE_SIGN and returns the windowsSign options for Forge's packager and Squirrel maker, or undefined for an
 * unsigned build. The hook (scripts/sign-hook.mjs) runs in other processes, so its settings travel in a file named
 * by REVIVE_SIGN_CONFIG, which those processes inherit.
 * @param {{ description: string }} options
 * @returns {{ hookModulePath: string } | undefined}
 */
export function prepareSigning(options) {
  const mode = parseSignMode(process.env.REVIVE_SIGN);
  if (mode === 'off') return undefined;

  const account = signingAccount(mode);
  fs.mkdirSync(SIGNING_DIR, { recursive: true });
  const metadata = path.join(SIGNING_DIR, 'metadata.json');
  fs.writeFileSync(metadata, JSON.stringify(dlibMetadata(account), null, 2) + '\n');
  const config = {
    mode,
    signtool: bundledSigntool(),
    dlib: DLIB_PATH,
    metadata,
    log: LOG_PATH,
    description: options.description,
  };
  if (mode === 'azure') checkAzurePrerequisites(config, account);

  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  fs.writeFileSync(LOG_PATH, `REVIVE_SIGN=${mode} ${new Date().toISOString()}\n`);
  const configPath = path.join(SIGNING_DIR, 'hook-config.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
  process.env.REVIVE_SIGN_CONFIG = configPath;
  return { hookModulePath: path.join(appDir, 'scripts', 'sign-hook.mjs') };
}
