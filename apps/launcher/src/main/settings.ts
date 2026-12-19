import fs from 'node:fs/promises';
import path from 'node:path';

export interface Settings {
  /** The Titanfall 2 folder the player chose (or the only one detected). */
  gameDir?: string;
  /** Where Play goes: Revive's servers, or EA's official servers (-vanilla). Revive when unset. */
  mode?: 'revive' | 'ea';
}

export class SettingsStore {
  private cache: Settings | null = null;

  constructor(private readonly file: string) {}

  async load(): Promise<Settings> {
    if (this.cache) return this.cache;
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8')) as Settings;
      this.cache = typeof parsed === 'object' && parsed ? parsed : {};
    } catch {
      this.cache = {};
    }
    return this.cache;
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    const next = { ...(await this.load()), ...patch };
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify(next, null, 2));
    await fs.rename(`${this.file}.tmp`, this.file);
    this.cache = next;
    return next;
  }
}
