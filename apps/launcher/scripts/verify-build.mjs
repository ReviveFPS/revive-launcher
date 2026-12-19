#!/usr/bin/env node
// Checks what `pnpm make` built in out/make/squirrel.windows/x64/:
//   - the game client in the update package (.nupkg) is byte for byte what client/manifest.json lists. Signing must
//     skip it: the launcher checks every client file's SHA-256 when it installs the client.
//   - with --signed: every program file outside the client, and ReviveFPS-Setup.exe, has a valid Authenticode
//     signature (Windows' own check, Get-AuthenticodeSignature), and Revive's own programs name the publisher
//     (REVIVE_SIGN_PUBLISHER). Files that came signed (Microsoft's d3dcompiler_47.dll) keep their signature.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { unzipSync } from 'fflate';
import { isClientFile, signingPublisher } from './lib/signing.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const makeDir = path.join(appDir, 'out', 'make', 'squirrel.windows', 'x64');
const { values: args } = parseArgs({ options: { signed: { type: 'boolean', default: false } } });

/** @param {string} message */
function fail(message) {
  console.error(`verify-build: ${message}`);
  process.exit(1);
}

/** @param {Uint8Array} data */
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

if (!fs.existsSync(makeDir)) fail(`nothing built in ${makeDir}: run "pnpm make" first`);
const nupkgName = fs.readdirSync(makeDir).find((f) => f.endsWith('-full.nupkg'));
if (!nupkgName) fail(`no *-full.nupkg in ${makeDir}`);
const setupExe = path.join(makeDir, 'ReviveFPS-Setup.exe');
if (!fs.existsSync(setupExe)) fail(`no ${setupExe}`);

// NuGet stores names percent-encoded.
/** @param {string} name */
const entryPath = (name) => {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};
const appPrefix = 'lib/net45/';
const clientPrefix = `${appPrefix}resources/client/`;
const isPe = (/** @type {string} */ name) => /\.(exe|dll|node)$/i.test(name);
const entries = unzipSync(new Uint8Array(fs.readFileSync(path.join(makeDir, String(nupkgName)))), {
  filter: (f) => {
    const name = entryPath(f.name);
    return name.startsWith(clientPrefix) || (args.signed && name.startsWith(appPrefix) && isPe(name));
  },
});
/** @type {Map<string, Uint8Array>} */
const files = new Map(Object.entries(entries).map(([name, data]) => [entryPath(name), data]));

// 1. The client is untouched.
const manifestText = fs.readFileSync(path.join(appDir, 'client', 'manifest.json'), 'utf8');
const packedManifest = files.get(`${clientPrefix}manifest.json`);
if (!packedManifest) fail(`no ${clientPrefix}manifest.json in ${nupkgName}`);
if (Buffer.from(packedManifest).toString('utf8') !== manifestText)
  fail(
    'the packaged client/manifest.json differs from client/manifest.json: stage the client again and rebuild',
  );
/** @type {{ files: { target: string, path: string, sha256: string }[] }} */
const manifest = JSON.parse(manifestText);
const changed = manifest.files.filter((f) => {
  const data = files.get(`${clientPrefix}files/${f.target}/${f.path}`);
  return !data || sha256(data) !== f.sha256;
});
if (changed.length > 0)
  fail(
    `${changed.length} client files are missing or changed in ${nupkgName}, e.g. ${changed
      .slice(0, 5)
      .map((f) => `${f.target}/${f.path}`)
      .join(', ')}`,
  );
console.log(`verify-build: the client in ${nupkgName} matches its manifest (${manifest.files.length} files)`);

if (!args.signed) process.exit(0);
const PUBLISHER = signingPublisher();

// 2. Signatures: the installer, and every program file in the package outside the client.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'revive-verify-'));
const toCheck = [{ name: 'ReviveFPS-Setup.exe', file: setupExe }];
for (const [name, data] of files) {
  if (!name.startsWith(appPrefix) || !isPe(name) || isClientFile(`/${name}`)) continue;
  const file = path.join(tempDir, ...name.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  toCheck.push({ name, file });
}
const quote = (/** @type {string} */ s) => `'${s.replace(/'/g, "''")}'`;
const script =
  `@(${toCheck.map((c) => quote(c.file)).join(',')}) | ForEach-Object { ` +
  `$s = Get-AuthenticodeSignature -LiteralPath $_; ` +
  `[pscustomobject]@{ file = $_; status = [string]$s.Status; subject = [string]$s.SignerCertificate.Subject } ` +
  `} | ConvertTo-Json -Compress`;
// Without PSModulePath: run from PowerShell 7 (pwsh, the CI shell), it points Windows PowerShell 5.1 at pwsh's
// modules and Get-AuthenticodeSignature fails to load; 5.1 rebuilds its own default when the variable is absent.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PSMODULEPATH'),
);
const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
  encoding: 'utf8',
  env,
});
fs.rmSync(tempDir, { recursive: true, force: true });
/** @type {{ file: string, status: string, subject: string }[]} */
const results = [JSON.parse(output)].flat();
const publisher = new RegExp(`\\bO="?${PUBLISHER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"?(,|$)`);
const ours = (/** @type {string} */ name) =>
  /(^|\/)(ReviveFPS-Setup|ReviveFPS|ReviveFPS_ExecutionStub|squirrel)\.exe$/i.test(name);
const bad = toCheck.filter((c) => {
  const r = results.find((x) => x.file === c.file);
  return !r || r.status !== 'Valid' || (ours(c.name) && !publisher.test(r.subject));
});
for (const c of toCheck) {
  const r = results.find((x) => x.file === c.file);
  console.log(`verify-build: ${r?.status ?? 'missing'}  ${c.name}  ${r?.subject ?? ''}`);
}
if (bad.length > 0)
  fail(
    `${bad.length} of ${toCheck.length} files lack a valid signature (from ${PUBLISHER} for Revive's own)`,
  );
console.log(
  `verify-build: all ${toCheck.length} files have valid signatures, Revive's own from ${PUBLISHER}`,
);
