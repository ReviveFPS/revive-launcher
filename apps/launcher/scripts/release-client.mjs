#!/usr/bin/env node
// Publishes a Revive client release: players' launchers find it within the hour (and at their next start), download
// only the files that changed, and install it while the game is closed (src/main/clientfeed.ts, controller.ts).
//
//   pnpm release-client                     publish the staged client (client/, scripts/stage-client.mjs) and make it
//                                           the current release
//   pnpm release-client --version 0.1.0     a client staged before client releases (no version in its manifest)
//   pnpm release-client --no-current        upload the release but leave the current one in place
//   pnpm release-client --rollback 0.1.0    make an earlier release current again
//
// Normally GitHub Actions runs it (R2Revive .github/workflows/release-client.yml, when a push to main raises
// r2revive/client-version.txt). Needs AWS credentials and region, REVIVE_UPDATES_BUCKET and a signing key: in CI the KMS
// key named by REVIVE_CLIENT_SIGNING_KMS_KEY, otherwise the Ed25519 key file REVIVE_CLIENT_SIGNING_KEY (default
// %USERPROFILE%\.revive\client-signing-key.pem; created by scripts/client-signing-key.mjs). It does not read the
// release settings file, so a test client is not published by accident. On the feed (launcher.revivefps.com, prefix
// client/):
//   files/<sha256>.gz            each file, gzipped, uploaded once and never changed
//   releases/<version>.json      the signed manifest of each release (kept for rollbacks)
//   current.json                 a copy of the current release's (cached 60 seconds)
// A version is published once: the same version with other files is refused, so bump the version instead.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import {
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { GATEWAYS } from './lib/cfg.mjs';
import { signManifest, signManifestWithKms } from './lib/clientsign.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..', 'client');
const PREFIX = 'client';
const VERSION = /^\d+\.\d+\.\d+$/;

const { values: args } = parseArgs({
  options: {
    version: { type: 'string' },
    'no-current': { type: 'boolean', default: false },
    rollback: { type: 'string' },
    // A dry run: write the feed into this folder instead of the bucket (serve it and point a test launcher's
    // REVIVE_CLIENT_FEED at <server>/client).
    out: { type: 'string' },
  },
});

function fail(message) {
  console.error(`release-client: ${message}`);
  process.exit(1);
}

/** Where the feed lives: the bucket, or a local folder for --out. Keys look like client/current.json. */
function bucketStore() {
  const bucket = process.env.REVIVE_UPDATES_BUCKET;
  if (!bucket) fail('set REVIVE_UPDATES_BUCKET (the launcher updates bucket) and AWS_PROFILE');
  const s3 = new S3Client({});
  return {
    where: `s3://${bucket}`,
    async getText(key) {
      try {
        const answer = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        return await answer.Body.transformToString('utf8');
      } catch (error) {
        if (error instanceof NoSuchKey || error?.name === 'NoSuchKey') return null;
        throw error;
      }
    },
    async listKeys(prefix) {
      const keys = new Set();
      let token;
      do {
        const page = await s3.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
        );
        for (const object of page.Contents ?? []) keys.add(object.Key);
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return keys;
    },
    put: (key, body, contentType, cacheControl) =>
      s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: cacheControl,
        }),
      ),
  };
}

function folderStore(dir) {
  const full = (key) => path.join(dir, ...key.split('/'));
  return {
    where: dir,
    async getText(key) {
      return fs.existsSync(full(key)) ? fs.readFileSync(full(key), 'utf8') : null;
    },
    async listKeys(prefix) {
      const base = full(prefix);
      if (!fs.existsSync(base)) return new Set();
      return new Set(fs.readdirSync(base).map((name) => `${prefix}${name}`));
    },
    async put(key, body) {
      fs.mkdirSync(path.dirname(full(key)), { recursive: true });
      fs.writeFileSync(full(key), body);
    },
  };
}

const store = args.out ? folderStore(path.resolve(args.out)) : bucketStore();
const getText = (key) => store.getText(key);
const putJson = (key, text, maxAge) => store.put(key, text, 'application/json', `public, max-age=${maxAge}`);

// --rollback: the release's signed envelope becomes current again; nothing is signed or uploaded besides.
if (args.rollback) {
  if (!VERSION.test(args.rollback)) fail(`--rollback takes a version like 0.1.0`);
  const text = await getText(`${PREFIX}/releases/${args.rollback}.json`);
  if (!text) fail(`there is no release ${args.rollback}`);
  const manifest = JSON.parse(JSON.parse(text).manifest);
  await putJson(`${PREFIX}/current.json`, text, 60);
  console.log(`release-client: ${manifest.version} (${manifest.fingerprint}) is current again.`);
  process.exit(0);
}

// 1. The staged client, checked.
const manifestPath = path.join(clientDir, 'manifest.json');
if (!fs.existsSync(manifestPath)) fail('no staged client: run "pnpm stage-client" first');
const staged = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (staged.placeholder) fail('the staged client is a placeholder: run "pnpm stage-client" first');
const commit = String(staged.r2revive?.commit ?? 'unknown');
if (commit === 'unknown' || commit.endsWith('-dirty')) {
  fail(`the staged client comes from R2Revive ${commit}: commit R2Revive, build and stage again`);
}
if (staged.gateway !== GATEWAYS.prod)
  fail(`the staged client points at ${staged.gateway}, not ${GATEWAYS.prod}`);

let manifest;
if (staged.schema === 1) {
  // Staged before client releases: the fingerprint was its version; name the release now.
  if (!args.version) fail('this client was staged before client releases: pass --version (e.g. 0.1.0)');
  const { version: fingerprint, ...rest } = staged;
  manifest = { ...rest, schema: 2, version: args.version, fingerprint };
} else if (staged.schema === 2) {
  if (args.version && args.version !== staged.version) {
    fail(`the staged client is ${staged.version}; stage it again with --version ${args.version}`);
  }
  manifest = staged;
} else {
  fail(`unknown manifest schema ${staged.schema}`);
}
if (!VERSION.test(manifest.version))
  fail(`the client version must look like 0.2.0, not "${manifest.version}"`);

console.log(`release-client: checking ${manifest.files.length} staged files ...`);
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
const contents = new Map(); // sha256 -> path of a staged copy
for (const file of manifest.files) {
  const source = path.join(clientDir, 'files', file.target, ...file.path.split('/'));
  const data = fs.readFileSync(source);
  if (data.length !== file.size || sha256(data) !== file.sha256) {
    fail(`staged file ${file.target}/${file.path} does not match the manifest: stage again`);
  }
  contents.set(file.sha256, source);
}

// 2. Signed: with the KMS key in CI, otherwise with the key file on this PC.
const manifestText = JSON.stringify(manifest);
let envelope;
const kmsKey = process.env.REVIVE_CLIENT_SIGNING_KMS_KEY;
if (kmsKey) {
  const { KMSClient, GetPublicKeyCommand, SignCommand } = await import('@aws-sdk/client-kms');
  const kms = new KMSClient({});
  const signed = await signManifestWithKms(manifestText, {
    publicKeyDer: async () => (await kms.send(new GetPublicKeyCommand({ KeyId: kmsKey }))).PublicKey,
    signDigest: async (digest) =>
      (
        await kms.send(
          new SignCommand({
            KeyId: kmsKey,
            Message: digest,
            MessageType: 'DIGEST',
            SigningAlgorithm: 'ECDSA_SHA_256',
          }),
        )
      ).Signature,
  });
  console.log(`release-client: signed with ${kmsKey} (key id ${signed.signatures[0].keyId})`);
  envelope = JSON.stringify(signed);
} else {
  const keyFile =
    process.env.REVIVE_CLIENT_SIGNING_KEY ?? path.join(os.homedir(), '.revive', 'client-signing-key.pem');
  if (!fs.existsSync(keyFile))
    fail(`no signing key at ${keyFile} (scripts/client-signing-key.mjs creates one)`);
  envelope = JSON.stringify(signManifest(manifestText, fs.readFileSync(keyFile, 'utf8')));
}

// 3. A version is published once.
const releaseKey = `${PREFIX}/releases/${manifest.version}.json`;
const existing = await getText(releaseKey);
if (existing) {
  const published = JSON.parse(JSON.parse(existing).manifest);
  if (published.fingerprint !== manifest.fingerprint) {
    fail(
      `${manifest.version} is already released with other files (${published.fingerprint}): bump the version`,
    );
  }
  console.log(
    `release-client: ${manifest.version} is already uploaded; only the current release may change.`,
  );
}

// 4. Files the feed does not have yet.
if (!existing) {
  const have = await store.listKeys(`${PREFIX}/files/`);
  const missing = [...contents.keys()].filter((hash) => !have.has(`${PREFIX}/files/${hash}.gz`));
  let sent = 0;
  let bytes = 0;
  for (const hash of missing) {
    const body = gzipSync(fs.readFileSync(contents.get(hash)), { level: 9 });
    await store.put(
      `${PREFIX}/files/${hash}.gz`,
      body,
      'application/gzip',
      'public, max-age=31536000, immutable',
    );
    sent++;
    bytes += body.length;
    if (sent % 50 === 0 || sent === missing.length) {
      console.log(
        `release-client: uploaded ${sent}/${missing.length} files (${(bytes / 1024 / 1024).toFixed(1)} MB)`,
      );
    }
  }
  if (missing.length === 0) console.log('release-client: every file is already on the feed');
  await putJson(releaseKey, envelope, 86400);
}

// 5. Current.
if (args['no-current']) {
  console.log(
    `release-client: ${manifest.version} uploaded; the current release is unchanged (--no-current).`,
  );
} else {
  await putJson(`${PREFIX}/current.json`, existing ?? envelope, 60);
  console.log(
    `release-client: ${manifest.version} (${manifest.fingerprint}, R2Revive ${commit}) is the current client on ` +
      `${store.where}.${args.out ? '' : ' Launchers pick it up within the hour or at their next start.'}`,
  );
}
