#!/usr/bin/env node
// Writes licenses/THIRD-PARTY-NOTICES.txt: the credit to Northstar and the license of every third-party package
// that ends up inside the launcher (Vite bundles them and drops their license comments, so the notices have to
// travel separately). The Settings page shows the file (Credits and licenses).
//
//   node scripts/launcher-notices.mjs
//
// Run it again after adding a runtime dependency to the launcher, @revive/ui or @revive/stats-core, or after a
// major upgrade of one of the packages below, and commit the result. Electron and Chromium bring their own
// (LICENSE and LICENSES.chromium.html next to ReviveFPS.exe, written by electron-forge).
//
// The game client's notices are not here: stage-client puts Northstar's own LEGAL.txt, from the pinned release, into
// every client release (THIRD-PARTY-NOTICES.txt in the R2Revive and R2ReviveEA folders).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const outFile = path.join(appDir, 'licenses', 'THIRD-PARTY-NOTICES.txt');

// Packages in the built launcher, and where to resolve each from (a dependency's own dependencies resolve from it).
const PACKAGES = [
  { name: 'react', from: appDir },
  { name: 'react-dom', from: appDir },
  { name: 'scheduler', from: 'react-dom' },
  { name: 'electron-squirrel-startup', from: appDir },
  { name: 'debug', from: 'electron-squirrel-startup' },
  { name: 'ms', from: 'debug' },
  { name: '@fontsource/inter', from: path.join(appDir, '..', '..', 'packages', 'ui') },
  { name: '@fontsource/space-grotesk', from: path.join(appDir, '..', '..', 'packages', 'ui') },
];

// Northstar's notice, as in R2Revive's LICENSE (NorthstarLauncher) and NorthstarMods' LICENSE: same text, same holder.
const NORTHSTAR_MIT = `MIT License

Copyright (c) 2021 R2Northstar

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

// Code ported into the launcher's own source (src/main/minimaps/bc7.ts).
const BCDEC_MIT = `bcdec (MIT)
===========

The launcher's BC7 texture decoder is ported from bcdec by Sergii "iOrange" Kudlai:
https://github.com/iOrange/bcdec

Copyright (c) 2022 Sergii Kudlai

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const HEADER = `ReviveFPS launcher: credits, licenses and copyright notices

NORTHSTAR
=========

Revive's game client is built on Northstar, the open-source Titanfall 2 modding
framework by the R2Northstar team and its contributors:
https://github.com/R2Northstar

The client's Northstar.dll and R2ReviveLauncher.exe are built from R2Revive, a
modified version of NorthstarLauncher (https://github.com/R2Northstar/NorthstarLauncher).
The client also carries the Northstar.Client, Northstar.Custom and
Northstar.CustomServers mods from the Northstar release, and Revive's own mods
contain modified files from NorthstarMods (https://github.com/R2Northstar/NorthstarMods).
Both are used under the MIT License below. Revive is not affiliated with or
endorsed by the Northstar project. Thank you to everyone who built it.

The client's full notices, including the third-party software Northstar uses,
are in THIRD-PARTY-NOTICES.txt in the R2Revive folder inside your Titanfall 2
folder.

${NORTHSTAR_MIT}`;

function fail(message) {
  console.error(`launcher-notices: ${message}`);
  process.exit(1);
}

const dirs = new Map();
function packageDir(name, from) {
  const base = dirs.get(from) ?? from;
  const require = createRequire(path.join(base, 'package.json'));
  try {
    return path.dirname(require.resolve(`${name}/package.json`));
  } catch {
    fail(`cannot find ${name} from ${base}: run pnpm install`);
  }
}

const sections = [HEADER, BCDEC_MIT];
for (const pkg of PACKAGES) {
  const dir = packageDir(pkg.name, pkg.from);
  dirs.set(pkg.name, dir);
  const { version, license } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const file = fs.readdirSync(dir).find((f) => /^licen[cs]e(\.md|\.txt)?$/i.test(f));
  if (!file) fail(`no license file in ${dir}`);
  const text = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n').trim();
  const title = `${pkg.name} ${version} (${license})`;
  sections.push(`${title}\n${'='.repeat(title.length)}\n\n${text}`);
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, sections.join('\n\n\n-----\n\n\n') + '\n');
console.log(`launcher-notices: wrote ${path.relative(appDir, outFile)} (${PACKAGES.length} packages)`);
