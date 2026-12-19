#!/usr/bin/env node
// Puts Microsoft's Artifact Signing plug-in for signtool (the dlib, NuGet package pinned in scripts/lib/signing.mjs)
// into apps/launcher/.signing/ (gitignored) for REVIVE_SIGN=azure builds. The package is downloaded once, cached in
// the temp folder and checked against the pinned SHA-512.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { DLIB_DIR, DLIB_PACKAGE } from './lib/signing.mjs';

/** @param {string} message */
function fail(message) {
  console.error(`signing-tools: ${message}`);
  process.exit(1);
}

const { id, version, sha512 } = DLIB_PACKAGE;
const lowerId = id.toLowerCase();
const DLIB = 'Azure.CodeSigning.Dlib.dll';

if (fs.existsSync(path.join(DLIB_DIR, DLIB))) {
  console.log(`signing-tools: ${id} ${version} is already in ${DLIB_DIR}`);
  process.exit(0);
}

/** @param {Uint8Array} data */
const hash = (data) => createHash('sha512').update(data).digest('base64');
const cachePath = path.join(os.tmpdir(), `${lowerId}.${version}.nupkg`);
let pkg = fs.existsSync(cachePath) ? fs.readFileSync(cachePath) : null;
if (!pkg || hash(pkg) !== sha512) {
  const url = `https://api.nuget.org/v3-flatcontainer/${lowerId}/${version}/${lowerId}.${version}.nupkg`;
  console.log(`signing-tools: downloading ${id} ${version} ...`);
  const response = await fetch(url);
  if (!response.ok) fail(`download failed: HTTP ${response.status} for ${url}`);
  pkg = Buffer.from(await response.arrayBuffer());
  if (hash(pkg) !== sha512) fail('the downloaded package does not match the pinned SHA-512');
  fs.writeFileSync(cachePath, pkg);
}

// The x64 dlib and its dependencies, a flat folder in the package; signtool from @electron/windows-sign is x64 too.
const prefix = 'bin/x64/';
const entries = unzipSync(new Uint8Array(pkg), { filter: (f) => f.name.startsWith(prefix) });
const staging = `${DLIB_DIR}.partial`;
fs.rmSync(staging, { recursive: true, force: true });
fs.mkdirSync(staging, { recursive: true });
let count = 0;
for (const [name, data] of Object.entries(entries)) {
  if (name.endsWith('/')) continue;
  const file = name.slice(prefix.length);
  if (!/^[\w.-]+$/.test(file)) fail(`unexpected file in the package: ${name}`);
  fs.writeFileSync(path.join(staging, file), data);
  count++;
}
if (!fs.existsSync(path.join(staging, DLIB))) fail(`no ${prefix}${DLIB} in the package`);
fs.rmSync(DLIB_DIR, { recursive: true, force: true });
fs.renameSync(staging, DLIB_DIR);
console.log(`signing-tools: ${id} ${version}, ${count} files in ${DLIB_DIR}`);
