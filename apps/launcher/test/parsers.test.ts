import { describe, expect, it } from 'vitest';
import { isSafeRelativePath, validateManifest } from '../src/main/bundle';
import { parseTasklistCsv, isGameRunning } from '../src/main/processes';
import { parseRegQueryValue } from '../src/main/registry';
import { parseVdf, vdfGet, vdfObject } from '../src/main/vdf';
import { buildLaunchArgs } from '../src/main/launch';

describe('parseRegQueryValue', () => {
  const output = [
    '',
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Respawn\\Titanfall2',
    '    Install Dir    REG_SZ    C:\\Program Files\\EA Games\\Titanfall2\\',
    '    Locale    REG_SZ    en_US',
    '',
  ].join('\r\n');

  it('reads a value whose name has a space', () => {
    expect(parseRegQueryValue(output, 'Install Dir')).toBe('C:\\Program Files\\EA Games\\Titanfall2\\');
  });

  it('matches the value name case-insensitively', () => {
    expect(parseRegQueryValue(output, 'locale')).toBe('en_US');
  });

  it('returns null for a missing or empty value', () => {
    expect(parseRegQueryValue(output, 'Missing')).toBeNull();
    expect(parseRegQueryValue('    Empty    REG_SZ    \r\n', 'Empty')).toBeNull();
  });
});

describe('parseVdf', () => {
  const library = `
"libraryfolders"
{
	"0"
	{
		"path"		"C:\\\\Program Files (x86)\\\\Steam"
		"apps"
		{
			"228980"		"123"
		}
	}
	"1"
	{
		"path"		"D:\\\\SteamLibrary"
		// a comment
		"apps"
		{
			"1237970"		"68719476736"
		}
	}
}`;

  it('parses nested objects and unescapes backslashes', () => {
    const root = parseVdf(library);
    const folders = vdfObject(vdfGet(root, 'LibraryFolders'));
    expect(vdfGet(vdfObject(folders?.['1']), 'path')).toBe('D:\\SteamLibrary');
    expect(vdfObject(vdfGet(vdfObject(folders?.['1']), 'apps'))?.['1237970']).toBe('68719476736');
  });

  it('survives truncated input', () => {
    expect(() => parseVdf('"a" { "b" "c"')).not.toThrow();
  });
});

describe('processes', () => {
  it('parses tasklist csv', () => {
    const out =
      '"System Idle Process","0","Services","0","8 K"\r\n"R2ReviveLauncher.exe","4242","Console","1","3,000,000 K"\r\n';
    expect(parseTasklistCsv(out)).toEqual(['system idle process', 'r2revivelauncher.exe']);
  });

  it('knows the game process names', async () => {
    expect(await isGameRunning(async () => ['explorer.exe', 'r2revivelauncher.exe'])).toBe(true);
    expect(await isGameRunning(async () => ['explorer.exe'])).toBe(false);
  });
});

describe('launch arguments', () => {
  it('carries only fixed flags and the profile', () => {
    expect(buildLaunchArgs('R2Revive')).toEqual(['-profile=R2Revive', '-novid', '-noallocconsole']);
  });

  it('adds the EA token consent in Revive mode only', () => {
    expect(buildLaunchArgs('R2Revive', false, true)).toEqual([
      '-profile=R2Revive',
      '-novid',
      '-noallocconsole',
      '-rv_token_consent',
    ]);
    expect(buildLaunchArgs('R2ReviveEA', true, true)).not.toContain('-rv_token_consent');
  });
});

describe('client manifest', () => {
  it('rejects paths that leave their folder', () => {
    for (const bad of ['../x', 'a/../b', '/abs', 'C:/x', 'a\\b', '', 'a//b', './a']) {
      expect(isSafeRelativePath(bad), bad).toBe(false);
    }
    expect(isSafeRelativePath('mods/Northstar.Client/mod.json')).toBe(true);
  });

  it('validates entries', () => {
    const base = {
      schema: 1,
      version: 'v',
      profile: 'R2Revive',
      gateway: 'https://gateway.revivefps.com',
      r2revive: { commit: 'abc' },
      northstar: { version: '1.31.14' },
      createdAt: '',
    };
    const file = { target: 'profile', path: 'Northstar.dll', sha256: 'a'.repeat(64), size: 1 };
    expect(() => validateManifest({ ...base, files: [file] })).not.toThrow();
    expect(() => validateManifest({ ...base, files: [{ ...file, path: '../evil.dll' }] })).toThrow();
    expect(() => validateManifest({ ...base, profile: '..', files: [] })).toThrow();
    expect(() => validateManifest({ ...base, files: [{ ...file, target: 'system32' }] })).toThrow();
  });
});
