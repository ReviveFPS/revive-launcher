import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { canWrite, grantScript } from '../src/main/folderaccess';
import { tempDir } from './helpers';

describe('game folder access', () => {
  it('finds a writable folder writable and leaves no probe file behind', async () => {
    const dir = await tempDir('writable');
    expect(await canWrite(dir)).toBe(true);
    expect(await fs.readdir(dir)).toEqual([]);
    expect(await canWrite(path.join(dir, 'missing'))).toBe(false);
  });

  it('quotes the folder for PowerShell and icacls', () => {
    const script = grantScript("C:\\Games\\Pilot's Titanfall2");
    expect(script).toContain("$dir = 'C:\\Games\\Pilot''s Titanfall2'");
    expect(script).toContain('/grant *${sid}:(OI)(CI)M');
    expect(script).toContain('-Verb RunAs');
    // A drive root would end in a backslash that escapes icacls' closing quote.
    expect(grantScript('D:\\')).toContain("$dir = 'D:\\.'");
  });
});
