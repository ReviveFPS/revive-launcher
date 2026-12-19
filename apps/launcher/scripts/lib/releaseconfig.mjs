// The names of Revive's own services (bucket, signing keys, code signing account) are not in this repository. Release
// scripts read them from the environment, or from a file outside it: %USERPROFILE%\.revive\release.env, or the file
// REVIVE_RELEASE_CONFIG names (README "Release settings").
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';

/**
 * Sets the file's values in `env` where `env` has none yet. Without a file nothing changes.
 * @param {Record<string, string | undefined>} [env]
 */
export function loadReleaseConfig(env = process.env) {
  const file = env.REVIVE_RELEASE_CONFIG || path.join(os.homedir(), '.revive', 'release.env');
  if (!fs.existsSync(file)) return;
  for (const [name, value] of Object.entries(parseEnv(fs.readFileSync(file, 'utf8')))) env[name] ||= value;
}

/**
 * A release setting; throws when it is not set.
 * @param {string} name
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function releaseSetting(name, env = process.env) {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set (README "Release settings")`);
  return value;
}
