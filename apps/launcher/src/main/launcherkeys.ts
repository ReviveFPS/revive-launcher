// Public keys that may sign launcher releases (launcherfeed.ts checks every release against them before Squirrel sees
// it). The private key never sits in this repository. It is not the client key (clientkeys.ts), so a client release can
// never pass as a launcher release. scripts/publish-launcher.mjs refuses to sign with a key that is not listed here,
// both in the release it publishes and in the live release whose launchers will check it.
//
// To replace a key: add the new one here, release a launcher signed with the old key, wait until players have it,
// then sign with the new key and remove the old one. A launcher with no key here can never update itself.
export const LAUNCHER_SIGNING_KEYS: readonly string[] = [
  // 8eb0ee106a8c3636 (ECDSA P-256)
  `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEvE/Kt3zD6ok4/Nfm/Fo6IqmweR77
dAuyfAIcPQC2Q2BI9ar7rRpaNS9CHvVhomm6eFxAyCUccrSRQ4i/gkUY0w==
-----END PUBLIC KEY-----`,
];
