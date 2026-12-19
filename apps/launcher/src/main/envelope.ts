import { createHash, createPublicKey, verify } from 'node:crypto';

// Signed envelopes, the one shape both of the launcher's feeds use (scripts/lib/clientsign.mjs writes them):
//   { "schema": 1, "manifest": "<the manifest JSON, as signed>", "signatures": [{ "keyId", "signature" }] }
// The manifest stays a string so the bytes checked are exactly the bytes that were signed. Each feed has its own keys
// (clientkeys.ts, launcherkeys.ts) and its own manifest, which names its kind, so one feed's envelope never passes as
// the other's.

export interface Envelope {
  schema: number;
  manifest: string;
  signatures: { keyId: string; signature: string }[];
}

/** The first 16 hex characters of the SHA-256 of the public key (SPKI DER): names the key in signatures. */
export function keyIdOf(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex').slice(0, 16);
}

export type EnvelopeCheck =
  { ok: true; manifest: string } | { ok: false; reason: 'unreadable' | 'format' | 'unsigned' };

/** Checks an envelope's signatures against `publicKeys`; one valid signature from a listed key is enough. */
export function checkEnvelope(text: string, publicKeys: readonly string[]): EnvelopeCheck {
  let envelope: Partial<Envelope>;
  try {
    envelope = JSON.parse(text) as Partial<Envelope>;
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  if (
    envelope?.schema !== 1 ||
    typeof envelope.manifest !== 'string' ||
    !Array.isArray(envelope.signatures)
  ) {
    return { ok: false, reason: 'format' };
  }
  const signed = Buffer.from(envelope.manifest, 'utf8');
  const keys = publicKeys.map((pem) => ({ id: keyIdOf(pem), key: createPublicKey(pem) }));
  const trusted = envelope.signatures.some((s) => {
    const key = keys.find((k) => k.id === s?.keyId);
    if (!key || typeof s.signature !== 'string') return false;
    // Ed25519 (releases signed on a PC) hashes on its own; the keys used by CI releases are ECDSA P-256 over
    // SHA-256.
    const algorithm = key.key.asymmetricKeyType === 'ed25519' ? null : 'sha256';
    try {
      return verify(algorithm, signed, key.key, Buffer.from(s.signature, 'base64'));
    } catch {
      return false; // a malformed signature
    }
  });
  return trusted ? { ok: true, manifest: envelope.manifest } : { ok: false, reason: 'unsigned' };
}
