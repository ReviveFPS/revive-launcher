import fs from 'node:fs/promises';
import path from 'node:path';
import type { LogChunk } from '../shared/api';

/** Northstar writes one log per game start: <profile>/logs/nslog<date>.txt. */
const LOG_PATTERN = /^nslog.*\.txt$/i;
const FIRST_CHUNK_BYTES = 64 * 1024;
const MAX_CHUNK_BYTES = 256 * 1024;

export function logsDir(profileDir: string): string {
  return path.join(profileDir, 'logs');
}

export async function latestLogFile(profileDir: string): Promise<string | null> {
  const dir = logsDir(profileDir);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return null;
  }
  let best: { file: string; mtime: number } | null = null;
  for (const name of names) {
    if (!LOG_PATTERN.test(name)) continue;
    const file = path.join(dir, name);
    const stat = await fs.stat(file).catch(() => null);
    if (stat?.isFile() && (!best || stat.mtimeMs > best.mtime)) best = { file, mtime: stat.mtimeMs };
  }
  return best?.file ?? null;
}

async function readRange(file: string, start: number, end: number): Promise<string> {
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(end - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

/**
 * The next piece of the newest log. Pass back `file` and `offset` from the previous chunk; a different newest
 * file (the game restarted) or a shorter file starts over with the last 64 KB.
 */
export async function readLogChunk(
  profileDir: string,
  file: string | null,
  offset: number,
): Promise<LogChunk> {
  const latest = await latestLogFile(profileDir);
  if (!latest) return { file: null, offset: 0, text: '', reset: file !== null };
  const size = (await fs.stat(latest)).size;
  if (latest !== file || offset > size) {
    const start = Math.max(0, size - FIRST_CHUNK_BYTES);
    return { file: latest, offset: size, text: await readRange(latest, start, size), reset: true };
  }
  if (offset === size) return { file, offset, text: '', reset: false };
  const end = Math.min(size, offset + MAX_CHUNK_BYTES);
  return { file, offset: end, text: await readRange(latest, offset, end), reset: false };
}
