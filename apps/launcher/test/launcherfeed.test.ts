import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  generateSigningKey,
  keyIdOf,
  signManifest,
  signManifestWithKms,
} from '../scripts/lib/clientsign.mjs';
import {
  compareVersions as scriptCompare,
  envelopeRelease,
  launcherKeyIds,
  launcherManifestText,
  parseReleases,
} from '../scripts/lib/launcherrelease.mjs';
import { CLIENT_SIGNING_KEYS } from '../src/main/clientkeys';
import { openEnvelope } from '../src/main/clientfeed';
import { compareVersions, LauncherFeed, openLauncherEnvelope, releasesLine } from '../src/main/launcherfeed';
import { LAUNCHER_SIGNING_KEYS } from '../src/main/launcherkeys';
import { fakeManifest, tempDir } from './helpers';

const FEED_PATH = '/updates/win32/x64';
const served = new Map<string, Buffer>();
const requests: string[] = [];
let server: http.Server;
let baseUrl: string;
const key = generateSigningKey();
const otherKey = generateSigningKey();

function packageOf(version: string, body: Buffer) {
  return {
    file: `ReviveFPS-${version}-full.nupkg`,
    size: body.length,
    sha256: createHash('sha256').update(body).digest('hex'),
    sha1: createHash('sha1').update(body).digest('hex'),
  };
}

/** Publishes a release the way scripts/publish-launcher.mjs does: the package, then the signed manifest. */
function publish(version: string, body: Buffer, privatePem = key.privatePem) {
  const pkg = packageOf(version, body);
  served.set(`${FEED_PATH}/${pkg.file}`, body);
  const text = launcherManifestText({ version, commit: 'abc1234', pkg });
  served.set(`${FEED_PATH}/launcher.json`, Buffer.from(JSON.stringify(signManifest(text, privatePem))));
  return pkg;
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push(req.url ?? '');
    const body = served.get(req.url ?? '');
    if (!body) {
      res.writeHead(403).end(); // what the feed says for a missing file
      return;
    }
    res.writeHead(200).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}${FEED_PATH}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function feed(publicKeys: readonly string[] = [key.publicPem]) {
  const stateDir = await tempDir('launcher-feed');
  return { feed: new LauncherFeed({ baseUrl, publicKeys, stateDir }), stateDir };
}

describe('LauncherFeed', () => {
  it('prepares a folder with the checked package and a RELEASES naming only it', async () => {
    const body = Buffer.from('the 0.2.0 package');
    const pkg = publish('0.2.0', body);
    const { feed: launcher, stateDir } = await feed();
    let downloads = 0;
    const prepared = await launcher.prepare('0.1.15', () => downloads++);
    expect(prepared).toEqual({
      kind: 'ready',
      version: '0.2.0',
      dir: path.join(stateDir, 'launcher-update'),
    });
    if (prepared.kind !== 'ready') throw new Error('unreachable');
    expect(await fs.readFile(path.join(prepared.dir, pkg.file))).toEqual(body);
    const releases = await fs.readFile(path.join(prepared.dir, 'RELEASES'), 'utf8');
    expect(releases).toBe(`${pkg.sha1.toUpperCase()} ${pkg.file} ${body.length}\r\n`);
    expect(parseReleases(releases)).toEqual([{ sha1: pkg.sha1, file: pkg.file, size: body.length }]);
    expect(downloads).toBe(1);

    // A second check finds the package already here and does not download it again.
    requests.length = 0;
    expect((await launcher.prepare('0.1.15', () => downloads++)).kind).toBe('ready');
    expect(downloads).toBe(1);
    expect(requests).toEqual([`${FEED_PATH}/launcher.json`]);

    // Once this launcher is that version, there is nothing to install and the download goes.
    expect(await launcher.prepare('0.2.0')).toEqual({ kind: 'current', version: '0.2.0' });
    await expect(fs.stat(prepared.dir)).rejects.toThrow();
  });

  it('refuses a release signed by another key, a changed manifest, or no manifest at all', async () => {
    const body = Buffer.from('package');
    publish('0.3.0', body, otherKey.privatePem);
    const { feed: launcher, stateDir } = await feed();
    await expect(launcher.prepare('0.1.15')).rejects.toThrow(/not signed by Revive/);

    const pkg = publish('0.3.0', body);
    const envelope = JSON.parse(served.get(`${FEED_PATH}/launcher.json`)!.toString());
    envelope.manifest = envelope.manifest.replace(pkg.sha256, 'f'.repeat(64));
    served.set(`${FEED_PATH}/launcher.json`, Buffer.from(JSON.stringify(envelope)));
    await expect(launcher.prepare('0.1.15')).rejects.toThrow(/not signed by Revive/);

    served.delete(`${FEED_PATH}/launcher.json`);
    await expect(launcher.prepare('0.1.15')).rejects.toThrow(/403/);
    // Nothing reached the folder Squirrel would read.
    await expect(fs.stat(path.join(stateDir, 'launcher-update', 'RELEASES'))).rejects.toThrow();
  });

  it('refuses a package that does not match the signed release, and keeps no part of it', async () => {
    const { feed: launcher, stateDir } = await feed();
    const pkg = publish('0.4.0', Buffer.from('the real package'));
    served.set(`${FEED_PATH}/${pkg.file}`, Buffer.from('the evil package'));
    await expect(launcher.prepare('0.1.15')).rejects.toThrow(/does not match the signed release/);

    served.set(`${FEED_PATH}/${pkg.file}`, Buffer.alloc(1024 * 1024));
    await expect(launcher.prepare('0.1.15')).rejects.toThrow(/larger than the release says/);

    served.delete(`${FEED_PATH}/${pkg.file}`);
    await expect(launcher.prepare('0.1.15')).rejects.toThrow(/403/);

    const dir = path.join(stateDir, 'launcher-update');
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it('takes a release signed with an ECDSA P-256 key the way CI signs it through KMS', async () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const ecPem = ec.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const text = launcherManifestText({ version: '0.5.0', pkg: packageOf('0.5.0', Buffer.from('x')) });
    const envelope = await signManifestWithKms(text, {
      publicKeyDer: async () => ec.publicKey.export({ type: 'spki', format: 'der' }),
      signDigest: async () => sign('sha256', Buffer.from(text), ec.privateKey),
    });
    expect(openLauncherEnvelope(JSON.stringify(envelope), [ecPem]).version).toBe('0.5.0');
    expect(() => openLauncherEnvelope(JSON.stringify(envelope), [key.publicPem])).toThrow(/not signed/);
    expect(envelopeRelease(JSON.stringify(envelope))).toEqual({ version: '0.5.0' });
  });
});

describe('launcher release manifests', () => {
  const pkg = packageOf('0.2.0', Buffer.from('package'));

  it('refuses manifests of another kind or with a bad package, even when signed', () => {
    const open = (manifest: unknown) =>
      openLauncherEnvelope(JSON.stringify(signManifest(JSON.stringify(manifest), key.privatePem)), [
        key.publicPem,
      ]);
    const good = JSON.parse(launcherManifestText({ version: '0.2.0', pkg }));
    expect(open(good).package).toEqual(pkg);

    // A signed client release is not a launcher release, and the other way round.
    const client = fakeManifest({ 'profile/Northstar.dll': 'dll' }, '0.2.0');
    expect(() => open(client)).toThrow(/not a launcher release/);
    expect(() =>
      openEnvelope(JSON.stringify(signManifest(JSON.stringify(good), key.privatePem)), [key.publicPem]),
    ).toThrow();

    expect(() => open({ ...good, package: { ...pkg, file: '..\\..\\evil.nupkg' } })).toThrow(/bad package/);
    expect(() => open({ ...good, package: { ...pkg, file: 'ReviveFPS-9.9.9-full.nupkg' } })).toThrow(
      /bad package/,
    );
    expect(() => open({ ...good, package: { ...pkg, size: 2 * 1024 ** 3 } })).toThrow(/bad package/);
    expect(() => open({ ...good, package: { ...pkg, sha1: 'nope' } })).toThrow(/bad package/);
    expect(() => open({ ...good, version: '0.2' })).toThrow(/valid version/);
    expect(() => open({ ...good, schema: 2 })).toThrow(/format/);
  });

  it('writes RELEASES lines Squirrel reads and compares versions as numbers', () => {
    expect(releasesLine(pkg)).toBe(`${pkg.sha1.toUpperCase()} ${pkg.file} ${pkg.size}`);
    expect(parseReleases(`\uFEFF${releasesLine(pkg)}\r\n`)).toEqual([
      { sha1: pkg.sha1, file: pkg.file, size: pkg.size },
    ]);
    expect(() => parseReleases('garbage')).toThrow(/would not read/);
    for (const compare of [compareVersions, scriptCompare]) {
      expect(compare('0.1.10', '0.1.9')).toBe(1);
      expect(compare('0.1.9', '0.1.10')).toBe(-1);
      expect(compare('1.0.0', '1.0.0')).toBe(0);
    }
  });

  it('reads key ids from launcherkeys.ts the way the release script does', () => {
    const source = `export const LAUNCHER_SIGNING_KEYS = [\n  \`${key.publicPem.trim()}\`,\n];\n`;
    expect(launcherKeyIds(source)).toEqual([keyIdOf(key.publicPem)]);
  });

  it('never shares a key between launcher and client releases', () => {
    const client = new Set(CLIENT_SIGNING_KEYS.map((pem) => keyIdOf(pem)));
    for (const pem of LAUNCHER_SIGNING_KEYS) expect(client.has(keyIdOf(pem))).toBe(false);
  });
});
