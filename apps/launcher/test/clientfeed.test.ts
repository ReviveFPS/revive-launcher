import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateSigningKey, signManifest, signManifestWithKms } from '../scripts/lib/clientsign.mjs';
import { ClientFeed, openEnvelope } from '../src/main/clientfeed';
import { fakeManifest, tempDir } from './helpers';

const files = {
  'root/R2ReviveLauncher.exe': 'launcher exe',
  'profile/Northstar.dll': 'the dll',
  'profile/mods/R2Revive.Client/mod.json': '{"Name":"R2Revive.Client"}',
  'profile/copy-of-dll.bin': 'the dll', // same content as Northstar.dll: downloaded once
};

/** A feed served from memory: path -> body. */
const served = new Map<string, Buffer>();
let server: http.Server;
let baseUrl: string;
const key = generateSigningKey();
const otherKey = generateSigningKey();

function publish(manifestText: string, privatePem = key.privatePem) {
  served.set('/client/current.json', Buffer.from(JSON.stringify(signManifest(manifestText, privatePem))));
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const body = served.get(req.url ?? '');
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/client`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function feed() {
  return new ClientFeed({ baseUrl, publicKeys: [key.publicPem], stateDir: await tempDir('feed-state') });
}

function serveFiles(contents: Record<string, string>) {
  for (const file of fakeManifest(contents).files) {
    const content = Object.entries(contents).find(([k]) => k.endsWith(file.path))![1];
    served.set(`/client/files/${file.sha256}.gz`, gzipSync(Buffer.from(content)));
  }
}

describe('ClientFeed', () => {
  it('takes only a manifest signed with a key it carries, and keeps it for starts without internet', async () => {
    const manifest = fakeManifest(files, '0.2.0');
    const text = JSON.stringify(manifest);
    publish(text);
    const client = await feed();
    expect(await client.saved()).toBeNull();
    expect((await client.latest()).version).toBe('0.2.0');
    expect((await client.saved())?.fingerprint).toBe('fp-0.2.0');

    publish(text, otherKey.privatePem);
    await expect(client.latest()).rejects.toThrow(/not signed by Revive/);
    // The saved release stays the one that checked out.
    expect((await client.saved())?.version).toBe('0.2.0');

    // A changed manifest under the old signature does not check out either.
    const envelope = signManifest(text, key.privatePem);
    envelope.manifest = envelope.manifest.replace('0.2.0', '9.9.9');
    expect(() => openEnvelope(JSON.stringify(envelope), [key.publicPem])).toThrow(/not signed by Revive/);
  });

  it('refuses manifests without a client or with unsafe paths, even when signed', () => {
    const placeholder = JSON.stringify({ ...fakeManifest({}, '0.2.0'), placeholder: true });
    expect(() =>
      openEnvelope(JSON.stringify(signManifest(placeholder, key.privatePem)), [key.publicPem]),
    ).toThrow(/no client/);
    const escaping = fakeManifest(files, '0.2.0');
    escaping.files[0]!.path = '../../Windows/evil.dll';
    expect(() =>
      openEnvelope(JSON.stringify(signManifest(JSON.stringify(escaping), key.privatePem)), [key.publicPem]),
    ).toThrow(/Bad file entry/);
  });

  it('takes a release signed with an ECDSA P-256 key the way CI signs it through KMS', async () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const ecPem = ec.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const text = JSON.stringify(fakeManifest(files, '0.2.0'));
    const envelope = await signManifestWithKms(text, {
      publicKeyDer: async () => ec.publicKey.export({ type: 'spki', format: 'der' }),
      // KMS signs the digest it is given; an ECDSA_SHA_256 signature over the manifest is the same signature.
      signDigest: async (digest) => {
        expect(digest.equals(createHash('sha256').update(text).digest())).toBe(true);
        return sign('sha256', Buffer.from(text), ec.privateKey);
      },
    });
    expect(openEnvelope(JSON.stringify(envelope), [key.publicPem, ecPem]).version).toBe('0.2.0');

    // Only launchers that carry the key take it, and only for the manifest it signed.
    expect(() => openEnvelope(JSON.stringify(envelope), [key.publicPem])).toThrow(/not signed by Revive/);
    const changed = { ...envelope, manifest: envelope.manifest.replace('0.2.0', '9.9.9') };
    expect(() => openEnvelope(JSON.stringify(changed), [ecPem])).toThrow(/not signed by Revive/);
    const garbled = { ...envelope, signatures: [{ ...envelope.signatures[0]!, signature: 'AAAA' }] };
    expect(() => openEnvelope(JSON.stringify(garbled), [ecPem])).toThrow(/not signed by Revive/);

    // Any other kind of KMS key is refused before it signs anything.
    const ed = generateKeyPairSync('ed25519');
    await expect(
      signManifestWithKms(text, {
        publicKeyDer: async () => ed.publicKey.export({ type: 'spki', format: 'der' }),
        signDigest: async () => Buffer.alloc(0),
      }),
    ).rejects.toThrow(/ECC_NIST_P256/);
  });

  it('downloads each needed file once, checks it, and reports progress up to the total', async () => {
    serveFiles(files);
    const manifest = fakeManifest(files, '0.2.0');
    const client = await feed();
    const progress: [number, number][] = [];
    const download = await client.download(manifest, manifest.files, (done, total) =>
      progress.push([done, total]),
    );
    for (const file of manifest.files) {
      const content = Object.entries(files).find(([k]) => k.endsWith(file.path))![1];
      expect(await fs.readFile(download.source.pathOf(file), 'utf8')).toBe(content);
    }
    const total = 'launcher exe'.length + 'the dll'.length + '{"Name":"R2Revive.Client"}'.length;
    expect(progress.at(-1)).toEqual([total, total]);
    const dir = path.dirname(download.source.pathOf(manifest.files[0]!));
    await download.dispose();
    await expect(fs.stat(dir)).rejects.toThrow();
  });

  it('fails on a file that does not match the release, or is larger than it should be', async () => {
    const manifest = fakeManifest({ 'profile/Northstar.dll': 'the dll' }, '0.2.0');
    const file = manifest.files[0]!;
    const client = await feed();

    served.set(`/client/files/${file.sha256}.gz`, gzipSync(Buffer.from('the DLL')));
    await expect(client.download(manifest, [file], () => {})).rejects.toThrow(/did not match/);

    served.set(`/client/files/${file.sha256}.gz`, gzipSync(Buffer.alloc(1024 * 1024)));
    await expect(client.download(manifest, [file], () => {})).rejects.toThrow(/larger than it should be/);

    served.delete(`/client/files/${file.sha256}.gz`);
    await expect(client.download(manifest, [file], () => {})).rejects.toThrow(/404/);
  });
});
