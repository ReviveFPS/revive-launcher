import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadReleaseConfig, releaseSetting } from './releaseconfig.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'revive-release-config-'));
const file = path.join(dir, 'release.env');
afterEach(() => fs.rmSync(file, { force: true }));

describe('release settings', () => {
  it('fills in what the environment does not set', () => {
    fs.writeFileSync(file, 'BUCKET=from-file\r\nPUBLISHER=Some Company LLC\r\n');
    /** @type {Record<string, string | undefined>} */
    const env = { REVIVE_RELEASE_CONFIG: file, BUCKET: 'from-env' };
    loadReleaseConfig(env);
    expect(env).toMatchObject({ BUCKET: 'from-env', PUBLISHER: 'Some Company LLC' });
  });

  it('works without a file, and names a missing setting', () => {
    /** @type {Record<string, string | undefined>} */
    const env = { REVIVE_RELEASE_CONFIG: file };
    loadReleaseConfig(env);
    expect(() => releaseSetting('BUCKET', env)).toThrow(/BUCKET is not set/);
  });
});
