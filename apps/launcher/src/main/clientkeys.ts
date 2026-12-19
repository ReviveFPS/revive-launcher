// Public keys that may sign Revive client releases (clientfeed.ts checks every release against them). Private keys
// never sit in this repository. To replace a key: add the new one here, release a launcher, wait until players
// have it, then sign with the new key and remove the old one.
export const CLIENT_SIGNING_KEYS: readonly string[] = [
  // 1db2712c9b6d0f64 (ECDSA P-256): signs releases from GitHub Actions
  `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEbdedmJspNeGzCl0udpp8hT24jClb
cHv57BatQKgoljFgkbvYdu0x7xYfIlGn1xDZN7YjGTjq3QRmypYULQd7hQ==
-----END PUBLIC KEY-----`,
  // b8fdab8de972b3cd (Ed25519): signs releases made by hand (scripts/client-signing-key.mjs)
  `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAXc4FMgMCuzJZdHrI8a8rSZF0A8VtKHuCp8K63v8GddE=
-----END PUBLIC KEY-----`,
];
