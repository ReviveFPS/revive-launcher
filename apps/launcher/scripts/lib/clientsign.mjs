// Signing for client releases (scripts/release-client.mjs). A release's manifest is signed either by the ECDSA P-256
// key in AWS KMS (GitHub Actions releases, R2Revive .github/workflows/release-client.yml) or by an Ed25519 key on the
// releasing PC (scripts/client-signing-key.mjs). The launcher carries both public keys (src/main/clientkeys.ts) and
// refuses any manifest it cannot verify (src/main/clientfeed.ts), so whoever can write to the feed still cannot hand
// players a DLL Revive did not sign.
//
// Envelope (client/current.json and client/releases/<version>.json on the feed):
//   { "schema": 1, "manifest": "<the manifest JSON, as signed>", "signatures": [{ "keyId", "signature" }] }
// The manifest stays a string so the bytes the launcher checks are exactly the bytes that were signed.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  KeyObject,
  sign,
  verify,
} from 'node:crypto';

export const ENVELOPE_SCHEMA = 1;

/** The first 16 hex characters of the SHA-256 of the public key (SPKI DER): names the key in signatures. */
export function keyIdOf(publicKey) {
  const key =
    publicKey instanceof KeyObject && publicKey.type === 'public' ? publicKey : createPublicKey(publicKey);
  const der = key.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex').slice(0, 16);
}

export function generateSigningKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }),
  };
}

/** Signs a manifest (as JSON text) and returns the envelope object. */
export function signManifest(manifestText, privateKeyPem) {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The client signing key must be an Ed25519 key.');
  const signature = sign(null, Buffer.from(manifestText, 'utf8'), key).toString('base64');
  return {
    schema: ENVELOPE_SCHEMA,
    manifest: manifestText,
    signatures: [{ keyId: keyIdOf(createPublicKey(key)), signature }],
  };
}

/**
 * Signs a manifest with an ECDSA P-256 key that never leaves AWS KMS and returns the envelope object. KMS takes at
 * most 4 KB of message and a manifest is far larger, so it signs the manifest's SHA-256 digest: that is exactly an
 * ECDSA_SHA_256 signature over the manifest, which the launcher checks with verify('sha256', manifest).
 * `kms.publicKeyDer()` returns the key's public half (SPKI DER, KMS GetPublicKey); `kms.signDigest(digest)` returns
 * the DER signature (KMS Sign, MessageType DIGEST, ECDSA_SHA_256).
 */
export async function signManifestWithKms(manifestText, kms) {
  const data = Buffer.from(manifestText, 'utf8');
  const publicKey = createPublicKey({
    key: Buffer.from(await kms.publicKeyDer()),
    format: 'der',
    type: 'spki',
  });
  if (publicKey.asymmetricKeyType !== 'ec' || publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('The KMS signing key must be an ECC_NIST_P256 key.');
  }
  const signature = await kms.signDigest(createHash('sha256').update(data).digest());
  // Checked here the way the launcher checks it, so a wrong key or algorithm never reaches the feed.
  if (!verify('sha256', data, publicKey, signature)) {
    throw new Error('The KMS signature does not verify against the manifest.');
  }
  return {
    schema: ENVELOPE_SCHEMA,
    manifest: manifestText,
    signatures: [{ keyId: keyIdOf(publicKey), signature: Buffer.from(signature).toString('base64') }],
  };
}
