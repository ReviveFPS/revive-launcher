#!/usr/bin/env node
// Stages the launcher that `electron-forge make` just built (`pnpm stage-launcher` runs both), to be signed
// and published by hand (scripts/publish-launcher.mjs). Nothing staged reaches players: installed launchers take an
// update only when launcher.json carries the launcher signing key's signature (src/main/launcherfeed.ts), and this
// script cannot sign.
//
//   pnpm stage-launcher                           make, then upload to staging/launcher/<version>/
//   node scripts/stage-launcher.mjs --out <dir>   a dry run into <dir>/staging/launcher/<version>/ (then
//                                                 publish-launcher --dry-run <dir>)
//
// GitHub Actions runs it (.github/workflows/release-launcher.yml) and keeps out/staged.json as the run's artifact
// launcher-<version>: publish-launcher checks the staged files against that copy. Uploaded in this order, the record
// last:
//   staging/launcher/<version>/ReviveFPS-<version>-full.nupkg
//   staging/launcher/<version>/ReviveFPS-Setup.exe
//   staging/launcher/<version>/RELEASES
//   staging/launcher/<version>/staged.json      version, commit, run, and each file's size and SHA-256
// Nothing is uploaded unless the build carries no client, the package matches RELEASES and the version is above the
// feed's signed launcher.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  checkBuild,
  compareVersions,
  envelopeRelease,
  FEED_PREFIX,
  LAUNCHER_MANIFEST,
  PUBLIC_FEED,
  STAGED_RECORD,
  stagedRecordText,
  STAGING_PREFIX,
} from './lib/launcherrelease.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const makeDir = path.join(appDir, 'out', 'make', 'squirrel.windows', 'x64');
const recordFile = path.join(appDir, 'out', STAGED_RECORD);

const { values: args } = parseArgs({ options: { out: { type: 'string' } } });

/** How long reading the feed may take, and how long an upload may go without sending anything. */
const FEED_TIMEOUT_MS = 30_000;
const UPLOAD_STALL_MS = 60_000;

function fail(message) {
  console.error(`stage-launcher: ${message}`);
  process.exit(1);
}

// Each step says when it starts, so a run that hangs shows where (the CI step also has a timeout).
const log = (message) => console.log(`stage-launcher: ${message}`);

// 1. The build from `electron-forge make`: this version, no client, RELEASES naming only it.
log('make finished, checking the build');
const { version } = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
let build;
try {
  build = await checkBuild(makeDir, version);
} catch (error) {
  fail(`${error.message} in out/make: run "pnpm stage-launcher" (it makes first)`);
}

// 2. From a commit, and above the feed's signed launcher (Squirrel only installs higher versions).
const store = args.out ? folderStore(path.resolve(args.out)) : bucketStore();
if (!args.out) {
  const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
  if (dirty) fail('the working tree has changes: commit them first (the release names its commit)');
}
const commit = (
  process.env.GITHUB_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' })
).trim();
log(`reading the feed's ${LAUNCHER_MANIFEST}`);
const live = await store.liveManifest();
if (live) {
  const liveVersion = envelopeRelease(live).version;
  if (compareVersions(version, liveVersion) <= 0) {
    fail(`the feed's signed launcher is ${liveVersion}: raise "version" in package.json above it`);
  }
}

// 3. The record, for the run's artifact and beside the files.
const run = process.env.GITHUB_RUN_ID
  ? { id: Number(process.env.GITHUB_RUN_ID), attempt: Number(process.env.GITHUB_RUN_ATTEMPT || 1) }
  : null;
const record = stagedRecordText({ version, commit, run, files: build.files });
fs.writeFileSync(recordFile, record);

// 4. Uploaded, the record last: publish-launcher refuses files that do not match it.
const prefix = `${STAGING_PREFIX}/${version}`;
for (const name of Object.keys(build.files)) {
  const file = path.join(makeDir, name);
  log(`uploading ${name} (${(fs.statSync(file).size / 1e6).toFixed(1)} MB)`);
  await store.putFile(`${prefix}/${name}`, file);
}
await store.put(`${prefix}/${STAGED_RECORD}`, record);
console.log(
  `stage-launcher: ${version} (${build.pkg.sha256.slice(0, 16)}, ${commit.slice(0, 7)}) staged in ` +
    `${store.where}/${prefix}. Players get it once "pnpm publish-launcher ${version}" signs it.`,
);

/** The launcher bucket. CI may only write staging/launcher/, so the live manifest is read from the public feed. */
function bucketStore() {
  const bucket = process.env.REVIVE_UPDATES_BUCKET;
  if (!bucket) fail('set REVIVE_UPDATES_BUCKET (the launcher updates bucket) and AWS credentials');
  const s3 = new S3Client({
    // socketTimeout fails an upload that stops sending; a slow one that keeps going is fine. (requestTimeout would
    // only warn in this SDK.)
    requestHandler: { connectionTimeout: 10_000, socketTimeout: UPLOAD_STALL_MS },
  });
  const put = (key, body, contentLength) =>
    s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: key.endsWith('.json') ? 'application/json' : 'application/octet-stream',
        ContentLength: contentLength,
      }),
    );
  return {
    where: `s3://${bucket}`,
    async liveManifest() {
      const response = await fetch(`${PUBLIC_FEED}/${LAUNCHER_MANIFEST}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
      }).catch((error) => fail(`could not read the feed's ${LAUNCHER_MANIFEST}: ${error.message}`));
      if (response.status === 403 || response.status === 404) return null; // none yet (the feed says 403)
      if (!response.ok) fail(`could not read the feed's ${LAUNCHER_MANIFEST}: ${response.status}`);
      return response.text();
    },
    put: (key, text) => put(key, text, Buffer.byteLength(text)),
    putFile: (key, file) => put(key, fs.createReadStream(file), fs.statSync(file).size),
  };
}

function folderStore(dir) {
  const full = (key) => path.join(dir, ...key.split('/'));
  const ensure = (key) => fs.mkdirSync(path.dirname(full(key)), { recursive: true });
  return {
    where: dir,
    async liveManifest() {
      const file = full(`${FEED_PREFIX}/${LAUNCHER_MANIFEST}`);
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    },
    put: async (key, text) => {
      ensure(key);
      fs.writeFileSync(full(key), text);
    },
    putFile: async (key, file) => {
      ensure(key);
      fs.copyFileSync(file, full(key));
    },
  };
}
