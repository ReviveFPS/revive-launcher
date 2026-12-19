#!/usr/bin/env node
// Publishes a launcher that GitHub Actions staged (scripts/stage-launcher.mjs) to every player. It is run by hand, by
// somebody who may use the launcher signing key. Installed launchers take an update only when launcher.json carries
// that signature (src/main/launcherfeed.ts), so a push to main can stage a launcher but never ship one.
//
//   pnpm publish-launcher [version]            the version defaults to package.json's
//   pnpm publish-launcher [version] --dry-run <dir>
//                                              reads <dir>/staging/launcher/<version>/ (stage-launcher --out <dir>),
//                                              signs with the Ed25519 key file REVIVE_LAUNCHER_SIGNING_KEY and writes
//                                              the feed into <dir>/updates/win32/x64/
//   pnpm publish-launcher [version] --dry-run <dir> --kms
//                                              the same, signed with the real KMS key (a test signing: proves the
//                                              key policy lets this session sign; nothing reaches the bucket)
//
// Before signing it checks that:
//   - no release-launcher.yml run is still going (one could be staging over the files);
//   - the newest artifact launcher-<version> comes from a successful release-launcher.yml run on main, and the bucket's
//     staged.json is that artifact (so the staged files are that run's);
//   - the staged files match staged.json, and the package is that version, carries no client and is all RELEASES lists;
//   - the run's commit is on origin/main (the launcher changes since the live release are listed);
//   - the feed's signed launcher is older, and the signing key is trusted by the launchers that will check this release
//     (the live release's launcherkeys.ts) and by this release (so it can check the next one);
// then it asks for the version to be typed. It uploads the copies it checked, not the bucket's, the manifest last.
// A real publish then adds the version's release on GitHub, which links to the installer.
// The bucket and the key come from REVIVE_UPDATES_BUCKET and REVIVE_LAUNCHER_SIGNING_KMS_KEY, set in the environment or
// in the release settings file (scripts/lib/releaseconfig.mjs).
import { execFileSync } from 'node:child_process';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { keyIdOf, signManifest, signManifestWithKms } from './lib/clientsign.mjs';
import {
  checkBuild,
  compareVersions,
  envelopeRelease,
  FEED_PREFIX,
  LAUNCHER_MANIFEST,
  launcherKeyIds,
  launcherManifestText,
  packageFileOf,
  parseStagedRecord,
  PUBLIC_FEED,
  releaseNotesText,
  sameFiles,
  SETUP_FILE,
  STAGED_RECORD,
  STAGING_PREFIX,
} from './lib/launcherrelease.mjs';
import { loadReleaseConfig, releaseSetting } from './lib/releaseconfig.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const repoDir = path.resolve(appDir, '..', '..');
const REPO = 'ReviveFPS/revive-launcher';
const WORKFLOW = '.github/workflows/release-launcher.yml';
const KEYS_FILE = 'apps/launcher/src/main/launcherkeys.ts';
const LAUNCHER_PATHS = ['apps/launcher', 'packages/stats-core', 'packages/ui', 'pnpm-lock.yaml', WORKFLOW];

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'dry-run': { type: 'string' }, kms: { type: 'boolean' } },
});
const dryRun = args['dry-run'] ? path.resolve(args['dry-run']) : null;
const useKms = !dryRun || !!args.kms;
const version =
  positionals[0] ?? JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version;
if (useKms) loadReleaseConfig();

function fail(message) {
  throw new Error(message);
}
const git = (...a) => execFileSync('git', a, { cwd: repoDir, encoding: 'utf8' }).trim();
const tryGit = (...a) => {
  try {
    return git(...a);
  } catch {
    return null;
  }
};
const gh = (...a) => execFileSync('gh', a, { cwd: repoDir, encoding: 'utf8' });

const work = fs.mkdtempSync(path.join(os.tmpdir(), `revive-publish-launcher-${version}-`));
try {
  await publish();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  const login = /sso|token|credential/i.test(`${error?.name} ${message}`);
  console.error(`publish-launcher: ${message}`);
  if (login) console.error('publish-launcher: sign in to AWS first (aws sso login)');
  process.exitCode = 1;
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}

async function publish() {
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`"${version}" is not a launcher version like 0.1.16`);
  if (args.kms && !dryRun) fail('--kms goes with --dry-run <dir>: a real publish always signs with KMS');
  const store = dryRun ? folderStore(dryRun) : await bucketStore();
  const staging = `${STAGING_PREFIX}/${version}`;

  // 1. Above the feed's signed launcher.
  const liveText = await store.liveManifest();
  const live = liveText ? envelopeRelease(liveText) : null;
  if (live && compareVersions(version, live.version) <= 0) {
    fail(`the feed's signed launcher is already ${live.version}: stage a higher version`);
  }

  // 2. The run that staged it, and its copy of staged.json (GitHub's word, apart from the bucket's).
  const ci = dryRun ? null : ciRun();

  // 3. The bucket's staged.json is that run's.
  const recordText = await store.readText(`${staging}/${STAGED_RECORD}`);
  if (!recordText) {
    fail(
      `nothing is staged for ${version}: push the version bump to main and let release-launcher.yml finish`,
    );
  }
  if (ci && recordText !== ci.recordText) {
    fail(
      `${staging}/${STAGED_RECORD} is not the one run ${ci.run.id} saved (another run staged over it, or something ` +
        'else wrote staging/): run the workflow again from the Actions tab',
    );
  }
  const record = parseStagedRecord(recordText);
  if (record.version !== version) fail(`staged.json is for ${record.version}, not ${version}`);
  if (ci && (record.commit !== ci.run.head_sha || record.run?.id !== ci.run.id)) {
    fail(`staged.json names commit ${record.commit} and run ${record.run?.id}, not the run that saved it`);
  }

  // 4. Built from main.
  if (!dryRun) {
    git('fetch', '--quiet', 'origin', 'main');
    if (tryGit('merge-base', '--is-ancestor', record.commit, 'origin/main') === null) {
      fail(`commit ${record.commit} is not on origin/main`);
    }
  }

  // 5. The staged files, downloaded once and checked; these copies are the ones uploaded.
  const dir = path.join(work, 'build');
  fs.mkdirSync(dir);
  for (const name of Object.keys(record.files))
    await store.download(`${staging}/${name}`, path.join(dir, name));
  const build = await checkBuild(dir, version).catch((error) => fail(`the staged build: ${error.message}`));
  if (!sameFiles(build.files, record.files)) fail('the staged files do not match staged.json');
  const liveCommit =
    live?.commit && tryGit('cat-file', '-e', `${live.commit}^{commit}`) !== null ? live.commit : null;

  // 6. A key the launchers checking this release trust, and that this release trusts for the next one.
  const signer = useKms ? await kmsSigner() : fileSigner();
  const keyId = await signer.keyId();
  if (dryRun) {
    const own = launcherKeyIds(fs.readFileSync(path.join(appDir, 'src', 'main', 'launcherkeys.ts'), 'utf8'));
    if (!own.includes(keyId))
      console.warn(`publish-launcher: key ${keyId} is not in launcherkeys.ts (dry run)`);
  } else {
    if (!launcherKeyIds(git('show', `${record.commit}:${KEYS_FILE}`)).includes(keyId)) {
      fail(
        `launcher ${version} does not carry key ${keyId} in launcherkeys.ts, so it could not check the next release`,
      );
    }
    if (live && !liveCommit) {
      console.warn(
        `publish-launcher: the live release's commit ${live.commit} is not in this clone; key not checked`,
      );
    } else if (liveCommit && !launcherKeyIds(git('show', `${liveCommit}:${KEYS_FILE}`)).includes(keyId)) {
      fail(`launchers on ${live.version} do not trust key ${keyId}: they would refuse this release`);
    }
  }

  // 7. What players get, and the go-ahead.
  const changes = liveCommit
    ? git('log', '--oneline', '--no-decorate', `${liveCommit}..${record.commit}`, '--', ...LAUNCHER_PATHS)
    : git('log', '--oneline', '--no-decorate', '-10', record.commit, '--', ...LAUNCHER_PATHS);
  const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;
  console.log('');
  console.log(`Launcher ${version}`);
  if (ci) console.log(`  staged by  https://github.com/${REPO}/actions/runs/${ci.run.id} (${ci.run.event})`);
  console.log(`  commit     ${tryGit('log', '-1', '--format=%h %s', record.commit) ?? record.commit}`);
  console.log(`  package    ${build.pkg.file}  ${mb(build.pkg.size)}  sha256 ${build.pkg.sha256}`);
  console.log(`  installer  ${SETUP_FILE}  ${mb(record.files[SETUP_FILE].size)}`);
  console.log(
    `  feed now   ${live ? `${live.version}${live.commit ? ` (${live.commit.slice(0, 7)})` : ''}` : 'no signed launcher yet'}`,
  );
  console.log(`  signed by  key ${keyId} (${signer.name})`);
  console.log('');
  console.log(liveCommit ? `Launcher changes since ${live.version}:` : 'Latest launcher changes:');
  console.log(changes ? changes.replace(/^/gm, '  ') : '  (none in the launcher folders)');
  console.log('');
  if (!dryRun) {
    if (!process.stdin.isTTY) fail('run it in a terminal: it asks before publishing');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question(`Type ${version} to sign it and publish it to every player: `)).trim();
    rl.close();
    if (answer !== version) fail('not published');
  }

  // 8. Signed, then uploaded, the manifest last: a launcher that sees it finds the package already there.
  const envelope = await signer.sign(
    launcherManifestText({ version, commit: record.commit, pkg: build.pkg }),
  );
  if (envelope.signatures[0].keyId !== keyId) fail('the signature names another key');
  const binary = 'application/octet-stream';
  await store.putFile(
    `${FEED_PREFIX}/${packageFileOf(version)}`,
    path.join(dir, packageFileOf(version)),
    binary,
    300,
  );
  await store.putFile(`${FEED_PREFIX}/${SETUP_FILE}`, path.join(dir, SETUP_FILE), binary, 300);
  await store.putFile(`${FEED_PREFIX}/RELEASES`, path.join(dir, 'RELEASES'), 'text/plain', 60);
  await store.put(`${FEED_PREFIX}/${LAUNCHER_MANIFEST}`, JSON.stringify(envelope), 'application/json', 60);
  console.log(
    `publish-launcher: launcher ${version} is live on ${store.where}.` +
      (dryRun ? '' : ' Launchers pick it up within the hour or at their next start.'),
  );

  // 9. The release on GitHub. The launcher is live by now, so a failure here is only a warning.
  if (!dryRun) {
    const notes = releaseNotesText(liveCommit ? { liveVersion: live.version, changes } : {});
    githubRelease(record.commit, notes);
  }
}

function githubRelease(commit, notes) {
  const file = path.join(work, 'release-notes.md');
  fs.writeFileSync(file, notes);
  const tag = `v${version}`;
  const title = `Revive FPS launcher ${version}`;
  try {
    const url = gh(
      ...['release', 'create', tag, '-R', REPO, '--target', commit],
      ...['--title', title, '--notes-file', file, '--latest'],
    );
    console.log(`publish-launcher: GitHub release ${url.trim()}`);
  } catch (error) {
    console.warn(`publish-launcher: the launcher is live, but its GitHub release failed: ${error.message}`);
    console.warn(
      `publish-launcher: add it with: gh release create ${tag} -R ${REPO} --target ${commit} --title "${title}" --latest`,
    );
    console.warn(`with these notes:\n\n${notes}`);
  }
}

/** The newest successful release-launcher.yml run on main that saved launcher-<version>, and its staged.json. */
function ciRun() {
  // A run still going may be staging over the files mid-way: wait, so that any mismatch below means tampering.
  const recent = JSON.parse(
    gh('api', `repos/${REPO}/actions/workflows/${path.basename(WORKFLOW)}/runs?per_page=20`),
  );
  const busy = recent.workflow_runs.find((r) => r.status !== 'completed');
  if (busy)
    fail(`a Release launcher run is still going (${busy.html_url}): wait for it, then run this again`);

  const list = JSON.parse(gh('api', `repos/${REPO}/actions/artifacts?name=launcher-${version}&per_page=100`));
  const artifact = list.artifacts
    .filter((a) => !a.expired)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (!artifact) {
    fail(
      `no release-launcher.yml run saved launcher-${version} (artifacts last 30 days): push the version bump`,
    );
  }
  const run = JSON.parse(gh('api', `repos/${REPO}/actions/runs/${artifact.workflow_run.id}`));
  if (run.path !== WORKFLOW || run.head_branch !== 'main' || run.head_repository?.full_name !== REPO) {
    fail(
      `launcher-${version} comes from run ${run.id} (${run.path} on ${run.head_branch}), not ${WORKFLOW} on main`,
    );
  }
  if (!['push', 'workflow_dispatch'].includes(run.event)) fail(`run ${run.id} was started by "${run.event}"`);
  if (run.status !== 'completed' || run.conclusion !== 'success') {
    fail(`run ${run.id} has not finished well (${run.status}, ${run.conclusion ?? 'running'}): wait for it`);
  }
  const into = path.join(work, 'ci');
  gh('run', 'download', String(run.id), '-R', REPO, '-n', `launcher-${version}`, '-D', into);
  return { run, recordText: fs.readFileSync(path.join(into, STAGED_RECORD), 'utf8') };
}

async function kmsSigner() {
  const keyName = releaseSetting('REVIVE_LAUNCHER_SIGNING_KMS_KEY');
  const { KMSClient, GetPublicKeyCommand, SignCommand } = await import('@aws-sdk/client-kms');
  const kms = new KMSClient({});
  let der;
  const publicKeyDer = async () =>
    (der ??= (await kms.send(new GetPublicKeyCommand({ KeyId: keyName }))).PublicKey);
  return {
    name: `${keyName}, profile ${process.env.AWS_PROFILE || 'default'}`,
    keyId: async () =>
      keyIdOf(createPublicKey({ key: Buffer.from(await publicKeyDer()), format: 'der', type: 'spki' })),
    sign: (text) =>
      signManifestWithKms(text, {
        publicKeyDer,
        signDigest: async (digest) =>
          (
            await kms.send(
              new SignCommand({
                KeyId: keyName,
                Message: digest,
                MessageType: 'DIGEST',
                SigningAlgorithm: 'ECDSA_SHA_256',
              }),
            )
          ).Signature,
      }),
  };
}

/** Dry runs only: an Ed25519 key file (scripts/client-signing-key.mjs makes one). */
function fileSigner() {
  const file = process.env.REVIVE_LAUNCHER_SIGNING_KEY;
  if (!file) fail('a dry run signs with the Ed25519 key file named by REVIVE_LAUNCHER_SIGNING_KEY');
  const pem = fs.readFileSync(file, 'utf8');
  return {
    name: 'key file',
    keyId: async () => keyIdOf(createPublicKey(createPrivateKey(pem))),
    sign: async (text) => signManifest(text, pem),
  };
}

async function bucketStore() {
  const bucket = releaseSetting('REVIVE_UPDATES_BUCKET');
  const { GetObjectCommand, PutObjectCommand, S3Client } = await import('@aws-sdk/client-s3');
  const s3 = new S3Client({});
  const get = async (key) => {
    try {
      return (await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body;
    } catch (error) {
      if (error?.name === 'NoSuchKey') return null;
      throw error;
    }
  };
  const put = (key, body, contentType, maxAge, contentLength) =>
    s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: `public, max-age=${maxAge}`,
        ContentLength: contentLength,
      }),
    );
  return {
    where: `s3://${bucket}`,
    readText: async (key) => (await get(key))?.transformToString() ?? null,
    async download(key, file) {
      const body = await get(key);
      if (!body) fail(`${key} is missing from the bucket`);
      await pipeline(body, fs.createWriteStream(file));
    },
    // What launchers see, at the public address (403 there means no such file).
    async liveManifest() {
      const response = await fetch(`${PUBLIC_FEED}/${LAUNCHER_MANIFEST}`, { cache: 'no-store' });
      if (response.status === 403 || response.status === 404) return null;
      if (!response.ok) fail(`could not read the feed's ${LAUNCHER_MANIFEST}: ${response.status}`);
      return response.text();
    },
    put: (key, text, contentType, maxAge) => put(key, text, contentType, maxAge, Buffer.byteLength(text)),
    putFile: (key, file, contentType, maxAge) =>
      put(key, fs.createReadStream(file), contentType, maxAge, fs.statSync(file).size),
  };
}

function folderStore(root) {
  const full = (key) => path.join(root, ...key.split('/'));
  const ensure = (key) => fs.mkdirSync(path.dirname(full(key)), { recursive: true });
  const readOrNull = (key) => (fs.existsSync(full(key)) ? fs.readFileSync(full(key), 'utf8') : null);
  return {
    where: root,
    readText: async (key) => readOrNull(key),
    async download(key, file) {
      if (!fs.existsSync(full(key))) fail(`${key} is missing from ${root}`);
      fs.copyFileSync(full(key), file);
    },
    liveManifest: async () => readOrNull(`${FEED_PREFIX}/${LAUNCHER_MANIFEST}`),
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
