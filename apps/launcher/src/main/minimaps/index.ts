// The Stats page's minimap pictures. They belong to the game, so the launcher does not ship them: it copies them once
// from the player's own game files into its data folder, in a separate process (src/minimapcopy.ts) that ends when it
// is done.
import fs from 'node:fs/promises';
import { pictureFile, type CopyJob } from './copy';
import { MINIMAPS } from './extract';

export interface MinimapsDeps {
  /** Where the pictures are kept (in the launcher's data folder). */
  dir: string;
  /** Runs the copy; resolves when it has ended, however it went. */
  run: (job: CopyJob, onCopied: (map: string) => void) => Promise<void>;
  onCopied: (map: string) => void;
}

export class Minimaps {
  private running = false;
  /** The game folders tried since the launcher started: what failed once is not tried again until the next start. */
  private readonly tried = new Set<string>();

  constructor(private readonly deps: MinimapsDeps) {}

  /** Copies the pictures still missing from this game folder. Does nothing while a copy runs. */
  async copyFrom(gameDir: string): Promise<void> {
    if (this.running || this.tried.has(gameDir)) return;
    this.running = true;
    this.tried.add(gameDir);
    try {
      const have = new Set(await fs.readdir(this.deps.dir).catch((): string[] => []));
      const maps = Object.keys(MINIMAPS).filter((map) => !have.has(`${map}.png`));
      if (maps.length > 0) await this.deps.run({ gameDir, outDir: this.deps.dir, maps }, this.deps.onCopied);
    } catch {
      // Without pictures the match map shows the positions alone.
    } finally {
      this.running = false;
    }
  }

  /** A map's picture as a data: URL, or null while there is none. */
  async picture(map: unknown): Promise<string | null> {
    if (typeof map !== 'string' || !Object.hasOwn(MINIMAPS, map)) return null;
    try {
      const png = await fs.readFile(pictureFile(this.deps.dir, map));
      return `data:image/png;base64,${png.toString('base64')}`;
    } catch {
      return null;
    }
  }
}
