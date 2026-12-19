// EA-mode games for the Stats page, read from the log R2Revive.Stats writes in the EA profile
// (<profile>/stats/r2revive_stats.jsonl). Nothing here leaves this PC: the log holds the names of everyone in the
// player's EA games.
//
// The log grows by about 170 KB a game and is never loaded whole. An index in the launcher's data folder keeps one
// summary per game with where that game's lines are in the log; the list and the totals read only the index, and
// opening a game reads only its lines. Each refresh reads what was added since the last one.
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildReport,
  isBackInLobby,
  isGameStart,
  readEAGame,
  STATS_VERSION,
  summarize,
  type LogLine,
  type MatchReport,
  type MatchSummary,
} from '@revive/stats-core';

export const EA_STATS_LOG = path.join('stats', 'r2revive_stats.jsonl');

/** A line that ends a game (finished, or left: back in the lobby) or starts the next one: what changes the list. */
const GAME_EDGE = /"event"\s*:\s*"(?:game_end|game_start|lobby)"/;
/** How far back `poll` reads before what it has seen, so an edge line cut in two by a read is still found. */
const EDGE_OVERLAP = 64;

interface IndexedGame {
  /** Byte range of the game's lines in the log: from its `game_start` line up to the next game's. */
  start: number;
  end: number;
  /** The player whose game it was: their name on the final scoreboard, and their EA id where the log has it. */
  player: string;
  playerId: string | null;
  /** Null for a game that cannot be shown (play never started, or the player is not on its scoreboard). */
  summary: MatchSummary | null;
  /** Whether the log shows the player back in the lobby after it: the match is over even without its end. */
  over?: boolean;
}

interface Index {
  /** The stats-core version the summaries were made with; another version rebuilds the index. */
  version: number;
  file: string;
  games: IndexedGame[];
}

export interface EAStatsOptions {
  /** The EA profile's stats log, or null while there is no game folder or no EA mode. */
  logFile: () => string | null;
  /** Where the index is kept (the launcher's data folder). */
  indexFile: string;
}

function parseLine(text: string): LogLine | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as LogLine) : null;
  } catch {
    // A line cut short by a crash, or one still being written.
    return null;
  }
}

function indexGame(lines: LogLine[], start: number, end: number): IndexedGame {
  const match = readEAGame(lines);
  return {
    start,
    end,
    player: match?.localName ?? '',
    playerId: match?.localId ?? null,
    summary: match && summarize(buildReport(match)),
    over: lines.some(isBackInLobby),
  };
}

/** The games in `file` from byte `from` on, each with its byte range. A last line without its newline is left out. */
async function scanGames(file: string, from: number): Promise<IndexedGame[]> {
  const games: IndexedGame[] = [];
  let lines: LogLine[] = [];
  let gameStart = -1;
  let offset = from;
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of createReadStream(file, { start: from }) as AsyncIterable<Buffer>) {
    let data: Buffer = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    for (let nl = data.indexOf(10); nl !== -1; nl = data.indexOf(10)) {
      const line = parseLine(data.toString('utf8', 0, nl));
      if (line && isGameStart(line)) {
        if (gameStart >= 0) games.push(indexGame(lines, gameStart, offset));
        gameStart = offset;
        lines = [];
      }
      if (line && gameStart >= 0) lines.push(line);
      offset += nl + 1;
      data = data.subarray(nl + 1);
    }
    rest = data;
  }
  if (gameStart >= 0) games.push(indexGame(lines, gameStart, offset));
  return games;
}

export class EAStats {
  private index: Index | null = null;
  /** One refresh at a time. */
  private queue: Promise<unknown> = Promise.resolve();
  /** The log and its size when `poll` last looked. */
  private watched: { file: string; size: number } | null = null;
  private polling = false;

  constructor(private readonly options: EAStatsOptions) {}

  private async loadIndex(file: string): Promise<Index> {
    if (this.index?.file === file) return this.index;
    try {
      const saved = JSON.parse(await fs.readFile(this.options.indexFile, 'utf8')) as Index;
      if (saved.version === STATS_VERSION && saved.file === file && Array.isArray(saved.games)) return saved;
    } catch {
      // No index yet, or an unreadable one: build it again.
    }
    return { version: STATS_VERSION, file, games: [] };
  }

  private async refresh(): Promise<Index | null> {
    const file = this.options.logFile();
    if (!file) return null;
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) return null;

    let index = await this.loadIndex(file);
    const last = index.games.at(-1);
    // A shorter log is another log (deleted, or replaced): start over.
    if (last && last.end > stat.size) index = { version: STATS_VERSION, file, games: [] };
    const indexedTo = index.games.at(-1)?.end ?? 0;
    if (stat.size > indexedTo || !this.index) {
      // The last game may have been unfinished when it was indexed, so it is read again with what follows it.
      const kept = index.games.slice(0, -1);
      const from = index.games.at(-1)?.start ?? 0;
      index = { version: STATS_VERSION, file, games: [...kept, ...(await scanGames(file, from))] };
      const temp = `${this.options.indexFile}.tmp`;
      await fs.mkdir(path.dirname(this.options.indexFile), { recursive: true });
      await fs.writeFile(temp, JSON.stringify(index));
      await fs.rename(temp, this.options.indexFile);
    }
    this.index = index;
    return index;
  }

  private current(): Promise<Index | null> {
    const next = this.queue.then(() => this.refresh());
    this.queue = next.catch(() => null);
    return next;
  }

  /**
   * Whether a game has ended or a new one started in the log since the last call. The game writes its log while it
   * runs, and a game that ends with the game left open changes nothing else the Stats page could notice, so the
   * launcher asks this every few seconds. The first call, and the first after the log moved, only takes note of the
   * log. Reads only what was added.
   */
  async poll(): Promise<boolean> {
    if (this.polling) return false;
    this.polling = true;
    try {
      const file = this.options.logFile();
      const stat = file ? await fs.stat(file).catch(() => null) : null;
      if (!file || !stat?.isFile()) {
        this.watched = null;
        return false;
      }
      const seen = this.watched;
      this.watched = { file, size: stat.size };
      if (!seen || seen.file !== file || stat.size === seen.size) return false;
      // A shorter log is another log: its games are other games.
      if (stat.size < seen.size) return true;
      const from = Math.max(0, seen.size - EDGE_OVERLAP);
      const handle = await fs.open(file, 'r');
      try {
        const buffer = Buffer.alloc(stat.size - from);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
        return GAME_EDGE.test(buffer.toString('utf8', 0, bytesRead));
      } finally {
        await handle.close();
      }
    } finally {
      this.polling = false;
    }
  }

  /**
   * The games that can be shown, oldest first, and whether a log exists. `player`: only this EA account's games (two
   * accounts can share a PC), by its name; null for all of them. An EA name can change, so the account's games are
   * those of every EA id that played under that name. A name the log has never seen filters nothing.
   *
   * `playingSince`: when the game is open, when it started (ms). The newest game in the log, still without its end and
   * started after that, is the match being played: it is left out until it ends, or until the player is back in the
   * lobby, the game closes or the next match starts, which make it an incomplete game.
   */
  async list(
    player: string | null,
    playingSince: number | null = null,
  ): Promise<{ log: boolean; games: MatchSummary[] }> {
    const index = await this.current().catch(() => null);
    if (!index) return { log: false, games: [] };
    const last = index.games.at(-1);
    const newest = last?.summary;
    const playing =
      playingSince !== null &&
      !last?.over &&
      newest?.result === 'incomplete' &&
      Date.parse(newest.startedAt) >= playingSince
        ? newest
        : null;
    const wanted = player?.toLowerCase();
    const named = index.games.filter((g) => g.summary && g.player.toLowerCase() === wanted);
    const ids = new Set(named.map((g) => g.playerId).filter((id) => id !== null));
    const games = index.games
      .filter((g) => g.summary !== playing)
      .filter((g) => named.length === 0 || named.includes(g) || (g.playerId !== null && ids.has(g.playerId)))
      .map((g) => g.summary)
      .filter((s): s is MatchSummary => s !== null)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    return { log: true, games };
  }

  /** One game's page, about `focus` (a player's name) or the player whose game it is. Null for an unknown id. */
  async report(id: string, focus?: string): Promise<MatchReport | null> {
    const index = this.index ?? (await this.current().catch(() => null));
    const game = index?.games.find((g) => g.summary?.id === id);
    if (!index || !game) return null;
    const handle = await fs.open(index.file, 'r');
    try {
      const buffer = Buffer.alloc(game.end - game.start);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, game.start);
      const lines = buffer
        .subarray(0, bytesRead)
        .toString('utf8')
        .split('\n')
        .map(parseLine)
        .filter((l): l is LogLine => l !== null);
      const match = readEAGame(lines);
      return match && buildReport(match, focus);
    } finally {
      await handle.close();
    }
  }
}
