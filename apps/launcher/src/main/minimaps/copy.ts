import fs from 'node:fs/promises';
import path from 'node:path';
import { extractMinimap, MINIMAPS } from './extract';

/** What the copy process (src/minimapcopy.ts) is asked to do. */
export interface CopyJob {
  gameDir: string;
  outDir: string;
  maps: string[];
}

export function pictureFile(outDir: string, map: string): string {
  return path.join(outDir, `${map}.png`);
}

/**
 * Copies these maps' pictures out of the game's files, one at a time, and calls `onCopied` after each. A map that
 * cannot be read (a damaged or missing file) is skipped: the match map then shows without a picture.
 */
export async function copyMinimaps(job: CopyJob, onCopied: (map: string) => void): Promise<void> {
  await fs.mkdir(job.outDir, { recursive: true });
  for (const map of job.maps) {
    const source = Object.hasOwn(MINIMAPS, map) ? MINIMAPS[map] : undefined;
    if (!source) continue;
    try {
      const pak = await fs.readFile(path.join(job.gameDir, 'r2', 'paks', 'Win64', source.pak));
      const png = extractMinimap(pak, source.id);
      // Renamed into place, so a launcher closed halfway never leaves half a picture.
      const file = pictureFile(job.outDir, map);
      await fs.writeFile(`${file}.tmp`, png);
      await fs.rename(`${file}.tmp`, file);
      onCopied(map);
    } catch (error) {
      console.warn(`No minimap for ${map}: ${(error as Error).message}`);
    }
  }
}
