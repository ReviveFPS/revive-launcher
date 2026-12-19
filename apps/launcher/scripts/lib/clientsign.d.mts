// Types for clientsign.mjs (used by the tests).
import type { KeyObject } from 'node:crypto';

export declare const ENVELOPE_SCHEMA: 1;
export declare function keyIdOf(publicKey: string | KeyObject): string;
export declare function generateSigningKey(): { privatePem: string; publicPem: string };
export declare function signManifest(
  manifestText: string,
  privateKeyPem: string,
): { schema: 1; manifest: string; signatures: { keyId: string; signature: string }[] };
export declare function signManifestWithKms(
  manifestText: string,
  kms: { publicKeyDer(): Promise<Uint8Array>; signDigest(digest: Buffer): Promise<Uint8Array> },
): Promise<{ schema: 1; manifest: string; signatures: { keyId: string; signature: string }[] }>;
