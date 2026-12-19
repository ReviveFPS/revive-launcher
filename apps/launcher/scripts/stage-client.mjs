#!/usr/bin/env node
// Stages the R2Revive client into apps/launcher/client/ (gitignored):
//   client/manifest.json             version (R2Revive r2revive/client-version.txt, as built into Northstar.dll),
//                                    fingerprint (content hash), sources, every file with its SHA-256
//   client/files/root/...            goes into the Titanfall 2 folder (R2ReviveLauncher.exe)
//   client/files/profile/...         goes into <game>/R2Revive (Northstar.dll, mods, THIRD-PARTY-NOTICES.txt)
// That is the pinned Northstar release's core mods, R2Revive's client mods and DLL, and the two configs pointed at the
// Revive gateway; plus the credit to Northstar and its license notices (from the release's LEGAL.txt), which every
// client release must carry.
// From there, `pnpm release-client` publishes it as a client release (players' launchers download it), or a launcher
// built with it (pnpm start / pnpm make) installs it directly, for a local test. Launcher releases carry no client:
// stage a placeholder before `pnpm stage-launcher`.
//
//   node scripts/stage-client.mjs                     from ../../../revive-gameclient (build/game, r2revive/mods), prod gateway
//   node scripts/stage-client.mjs --r2revive <dir>    another R2Revive checkout with a build
//   node scripts/stage-client.mjs --environment local the local compose gateway (developer builds only)
//   node scripts/stage-client.mjs --placeholder       no client (launcher releases, CI builds)
//
// The Northstar version and its SHA-256 come from the client repository (r2revive/northstar-release.txt). The release
// zip is downloaded once and cached in the temp folder, checked by SHA-256.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { unzipSync } from 'fflate';
import { GATEWAYS, setCfgLine } from './lib/cfg.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const workspace = path.resolve(appDir, '..', '..', '..');
const outDir = path.join(appDir, 'client');
const PROFILE = 'R2Revive';
const EA_PROFILE = 'R2ReviveEA';

const { values: args } = parseArgs({
  options: {
    r2revive: { type: 'string', default: path.join(workspace, 'revive-gameclient') },
    environment: { type: 'string', default: 'prod' },
    placeholder: { type: 'boolean', default: false },
  },
});

function fail(message) {
  console.error(`stage-client: ${message}`);
  process.exit(1);
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

function writeManifest(manifest) {
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

if (args.placeholder) {
  writeManifest({
    schema: 2,
    placeholder: true,
    version: 'placeholder',
    fingerprint: 'placeholder',
    profile: PROFILE,
    gateway: GATEWAYS.prod,
    r2revive: { commit: 'none' },
    northstar: { version: 'none' },
    createdAt: new Date().toISOString(),
    files: [],
  });
  console.log('stage-client: placeholder manifest written (this build carries no client).');
  process.exit(0);
}

const gateway = GATEWAYS[args.environment];
if (!gateway) fail(`--environment must be one of: ${Object.keys(GATEWAYS).join(', ')}`);

// Inputs from the R2Revive checkout.
const r2revive = path.resolve(args.r2revive);
const build = path.join(r2revive, 'build', 'game');
const r2rMods = path.join(r2revive, 'r2revive', 'mods');
for (const file of ['Northstar.dll', 'NorthstarLauncher.exe']) {
  if (!fs.existsSync(path.join(build, file)))
    fail(`no ${file} in ${build}. Build R2Revive first (r2revive\\build.cmd).`);
}
if (!fs.existsSync(r2rMods)) fail(`no client mods at ${r2rMods}`);

// The client's release version: R2Revive owns it (r2revive/client-version.txt). The build puts the version it was
// built with next to the DLL (the game sends it at login), so a version raised without rebuilding is caught here.
const versionFile = path.join(r2revive, 'r2revive', 'client-version.txt');
const builtVersionFile = path.join(build, 'client-version.txt');
if (!fs.existsSync(versionFile)) fail(`no ${versionFile} (e.g. 0.2.0)`);
if (!fs.existsSync(builtVersionFile))
  fail(`no ${builtVersionFile}: build R2Revive again (r2revive\\build.cmd)`);
const clientVersion = fs.readFileSync(versionFile, 'utf8').trim();
const builtVersion = fs.readFileSync(builtVersionFile, 'utf8').trim();
if (!/^\d+\.\d+\.\d+$/.test(clientVersion))
  fail(`the client version must look like 0.2.0, not "${clientVersion}"`);
if (builtVersion !== clientVersion) {
  fail(
    `the build is client ${builtVersion} but client-version.txt says ${clientVersion}: run r2revive\\build.cmd`,
  );
}

let commit = 'unknown';
try {
  commit = execFileSync('git', ['-C', r2revive, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  const dirty = execFileSync('git', ['-C', r2revive, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
  if (dirty) commit += '-dirty';
} catch {
  // Not a git checkout: keep "unknown".
}

// Northstar release: "<version> <SHA-256 of its zip>".
const northstarFile = path.join(r2revive, 'r2revive', 'northstar-release.txt');
if (!fs.existsSync(northstarFile)) fail(`no ${northstarFile} ("<Northstar version> <SHA-256 of its zip>")`);
const [nsVersion, nsSha] = fs.readFileSync(northstarFile, 'utf8').trim().split(/\s+/);
if (!/^\d+\.\d+\.\d+$/.test(nsVersion) || !/^[0-9a-f]{64}$/.test(nsSha ?? ''))
  fail(`${northstarFile} must hold a version and a SHA-256, like "1.31.14 1673acd5..."`);

const zipPath = path.join(os.tmpdir(), `Northstar.release.v${nsVersion}.zip`);
let zip = fs.existsSync(zipPath) ? fs.readFileSync(zipPath) : null;
if (!zip || sha256(zip) !== nsSha) {
  const url = `https://github.com/R2Northstar/Northstar/releases/download/v${nsVersion}/Northstar.release.v${nsVersion}.zip`;
  console.log(`stage-client: downloading Northstar v${nsVersion} ...`);
  const response = await fetch(url);
  if (!response.ok) fail(`download failed: HTTP ${response.status} for ${url}`);
  zip = Buffer.from(await response.arrayBuffer());
  if (sha256(zip) !== nsSha) fail('the downloaded Northstar zip does not match the pinned SHA-256');
  fs.writeFileSync(zipPath, zip);
}

// Lay out files/<target>/...: root (the game folder), profile (R2Revive, Revive mode) and eaProfile (R2ReviveEA, EA
// mode: -vanilla on official servers, stock menus, only the mods listed in EA_MODS).
const filesDir = path.join(outDir, 'files');
const profileOut = path.join(filesDir, 'profile');
const eaProfileOut = path.join(filesDir, 'eaProfile');
const rootOut = path.join(filesDir, 'root');
// R2Revive mods that belong to EA mode only: the local stats (EA servers keep none; Revive servers record matches
// themselves) and the stock main menu with its Multiplayer on Revive button. Every other R2Revive mod is Revive mode's.
const EA_MODS = ['R2Revive.EA', 'R2Revive.Stats'];

function writeOut(dest, data) {
  const resolved = path.resolve(dest);
  if (!resolved.startsWith(filesDir + path.sep))
    fail(`refusing to write outside the staging folder: ${dest}`);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, data);
}

// 1. Northstar core mods from the release zip (R2Northstar/mods/<mod>/...), and its LEGAL.txt for step 3b.
const LEGAL = 'R2Northstar/LEGAL.txt';
const entries = unzipSync(new Uint8Array(zip), {
  filter: (f) => f.name.startsWith('R2Northstar/mods/') || f.name === LEGAL,
});
const legal = entries[LEGAL];
if (!legal) fail(`no ${LEGAL} in the Northstar zip`);
delete entries[LEGAL];
let nsFiles = 0;
for (const [name, data] of Object.entries(entries)) {
  if (name.endsWith('/')) continue;
  const relative = name.slice('R2Northstar/'.length); // mods/<mod>/...
  if (relative.split('/').includes('..')) fail(`bad path in zip: ${name}`);
  writeOut(path.join(profileOut, ...relative.split('/')), data);
  nsFiles++;
}
if (nsFiles === 0) fail('no mods found in the Northstar zip');

// 2. R2Revive client mods (replace any same-named Northstar mod folder), each into its mode's profile.
for (const name of EA_MODS) {
  if (!fs.existsSync(path.join(r2rMods, name))) fail(`no ${name} in ${r2rMods}`);
}
for (const mod of fs.readdirSync(r2rMods, { withFileTypes: true })) {
  if (!mod.isDirectory()) continue;
  const dest = path.join(EA_MODS.includes(mod.name) ? eaProfileOut : profileOut, 'mods', mod.name);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(path.join(r2rMods, mod.name), dest, { recursive: true });
}

// 3. The DLL (in both profiles) and the launcher exe. The .pdb stays out of release builds (19 MB, only useful to
//    developers).
const dll = fs.readFileSync(path.join(build, 'Northstar.dll'));
writeOut(path.join(profileOut, 'Northstar.dll'), dll);
writeOut(path.join(eaProfileOut, 'Northstar.dll'), dll);
writeOut(
  path.join(rootOut, 'R2ReviveLauncher.exe'),
  fs.readFileSync(path.join(build, 'NorthstarLauncher.exe')),
);

// 3b. Credit and licenses. The DLL, the exe and the mods are Northstar's work, modified (MIT: its notice goes in every
//     copy). Northstar's LEGAL.txt holds its own notice and those of the libraries it builds in; R2Revive builds the
//     same ones (primedev/thirdparty), plus minizip-ng, whose notice is added from the checkout.
const minizipLicense = path.join(r2revive, 'primedev', 'thirdparty', 'minizip', 'LICENSE');
if (!fs.existsSync(minizipLicense))
  fail(`no ${minizipLicense}: check out R2Revive's submodules (git submodule update --init)`);
const notices = [
  'Revive client (R2Revive): credits, licenses and copyright notices',
  '',
  'The Revive client is built on Northstar, the open-source Titanfall 2 modding framework by the',
  'R2Northstar team and its contributors: https://github.com/R2Northstar',
  '',
  'Northstar.dll and R2ReviveLauncher.exe are built from R2Revive, a modified version of NorthstarLauncher',
  '(https://github.com/R2Northstar/NorthstarLauncher). The Northstar.Client, Northstar.Custom and',
  `Northstar.CustomServers mods come from the Northstar v${nsVersion} release, with the master server`,
  'setting changed, and the R2Revive mods contain modified files from NorthstarMods',
  '(https://github.com/R2Northstar/NorthstarMods). Both projects are Copyright (c) 2021 R2Northstar and are',
  'used under the MIT License, reproduced below with the notices of the third-party software Northstar uses,',
  `exactly as Northstar publishes them (LEGAL.txt in the Northstar v${nsVersion} release).`,
  'Revive is not affiliated with or endorsed by the Northstar project. Thank you to everyone who built it.',
  '',
  '=====',
  '',
  Buffer.from(legal).toString('utf8').replace(/\r\n/g, '\n').trim(),
  '',
  '-----',
  '',
  '',
  'MINIZIP-NG',
  '==========',
  '',
  fs.readFileSync(minizipLicense, 'utf8').replace(/\r\n/g, '\n').trim(),
  '',
]
  .join('\n')
  .replace(/\n/g, '\r\n');
writeOut(path.join(profileOut, 'THIRD-PARTY-NOTICES.txt'), notices);
writeOut(path.join(eaProfileOut, 'THIRD-PARTY-NOTICES.txt'), notices);

// 4. Point both configs that set the master server at the Revive gateway; the lobby never lists itself.
//    (A URL cannot be a launch argument: the console splits it at ':'.)
const clientCfg = path.join(profileOut, 'mods', 'Northstar.Client', 'mod', 'cfg', 'autoexec_ns_client.cfg');
const serverCfg = path.join(
  profileOut,
  'mods',
  'Northstar.CustomServers',
  'mod',
  'cfg',
  'autoexec_ns_server.cfg',
);
for (const cfg of [clientCfg, serverCfg]) if (!fs.existsSync(cfg)) fail(`missing ${cfg}`);
const hostLine = `ns_masterserver_hostname "${gateway}"`;
fs.writeFileSync(
  clientCfg,
  setCfgLine(fs.readFileSync(clientCfg, 'utf8'), 'ns_masterserver_hostname', hostLine),
);
let serverText = setCfgLine(fs.readFileSync(serverCfg, 'utf8'), 'ns_masterserver_hostname', hostLine);
serverText = setCfgLine(serverText, 'ns_report_server_to_masterserver', 'ns_report_server_to_masterserver 0');
fs.writeFileSync(serverCfg, serverText);

// 5. Manifest: every file with its hash; the fingerprint is a hash over all of them.
const files = [];
for (const target of ['root', 'profile', 'eaProfile']) {
  const base = path.join(filesDir, target);
  for (const entry of fs.readdirSync(base, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const data = fs.readFileSync(full);
    files.push({
      target,
      path: path.relative(base, full).split(path.sep).join('/'),
      sha256: sha256(data),
      size: data.length,
    });
  }
}
files.sort((a, b) => `${a.target}/${a.path}`.localeCompare(`${b.target}/${b.path}`));
const fingerprint = sha256(
  Buffer.from(files.map((f) => `${f.target}/${f.path}:${f.sha256}`).join('\n')),
).slice(0, 16);

writeManifest({
  schema: 2,
  version: clientVersion,
  fingerprint,
  profile: PROFILE,
  eaProfile: EA_PROFILE,
  gateway,
  r2revive: { commit },
  northstar: { version: nsVersion },
  createdAt: new Date().toISOString(),
  files,
});

const totalMb = files.reduce((sum, f) => sum + f.size, 0) / 1024 / 1024;
const mods = fs.readdirSync(path.join(profileOut, 'mods')).join(', ');
const eaMods = fs.readdirSync(path.join(eaProfileOut, 'mods')).join(', ');
console.log(
  `stage-client: ${files.length} files (${totalMb.toFixed(1)} MB), client ${clientVersion}, fingerprint ${fingerprint}`,
);
console.log(`stage-client: R2Revive ${commit}, Northstar v${nsVersion}, gateway ${gateway}`);
console.log(`stage-client: Revive mode (${PROFILE}): ${mods}; EA mode (${EA_PROFILE}): ${eaMods}`);
