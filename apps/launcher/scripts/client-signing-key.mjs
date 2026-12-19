#!/usr/bin/env node
// Creates the Ed25519 key that signs Revive client releases (scripts/release-client.mjs), once.
//
//   node scripts/client-signing-key.mjs            create the key (refuses to replace an existing one)
//   node scripts/client-signing-key.mjs --public   print the public key of the existing key
//
// The private key stays on this PC, outside every repository: REVIVE_CLIENT_SIGNING_KEY, or by default
// %USERPROFILE%\.revive\client-signing-key.pem. Keep a copy somewhere safe (a password manager): without it no new
// client can be released until a launcher carrying a new public key reaches every player. The public key goes into
// src/main/clientkeys.ts.
import { createPrivateKey, createPublicKey } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { generateSigningKey, keyIdOf } from './lib/clientsign.mjs';

const { values: args } = parseArgs({ options: { public: { type: 'boolean', default: false } } });
const keyFile =
  process.env.REVIVE_CLIENT_SIGNING_KEY ?? path.join(os.homedir(), '.revive', 'client-signing-key.pem');

function show(publicPem) {
  console.log(`client-signing-key: key id ${keyIdOf(publicPem)}`);
  console.log('client-signing-key: public key for src/main/clientkeys.ts:\n');
  console.log(publicPem.trim());
}

if (args.public) {
  if (!fs.existsSync(keyFile)) {
    console.error(`client-signing-key: no key at ${keyFile}`);
    process.exit(1);
  }
  const publicPem = createPublicKey(createPrivateKey(fs.readFileSync(keyFile, 'utf8'))).export({
    type: 'spki',
    format: 'pem',
  });
  show(publicPem);
  process.exit(0);
}

if (fs.existsSync(keyFile)) {
  console.error(`client-signing-key: a key already exists at ${keyFile}; not replacing it.`);
  console.error('client-signing-key: --public prints its public key.');
  process.exit(1);
}
const { privatePem, publicPem } = generateSigningKey();
fs.mkdirSync(path.dirname(keyFile), { recursive: true });
fs.writeFileSync(keyFile, privatePem, { mode: 0o600, flag: 'wx' });
console.log(`client-signing-key: private key written to ${keyFile}. Keep a copy somewhere safe.`);
show(publicPem);
