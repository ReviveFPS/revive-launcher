// Many games added up. A summary is the small record kept per game (the launcher's index for EA games, the api's
// rows for Revive games); totals are worked out from summaries alone, by this one function on both sides.
import type { MatchResult, MatchSource } from './model';
import { isTitanWeapon, mapName, modeName, weaponName } from './names';
import { STATS_VERSION, type MatchReport, type WeaponCount } from './report';

/** One game of one player, as the totals and the list of games need it. */
export interface MatchSummary {
  version: number;
  source: MatchSource;
  id: string;
  startedAt: string;
  map: string;
  mode: string;
  result: MatchResult;
  joinedLate: boolean;
  /** A custom game (private match); it counts by the same rule as any other game. */
  custom: boolean;
  scoreUs: number;
  scoreThem: number;
  durationSec: number;
  players: number;
  /** Place among everyone in the match, by score; 0 in an incomplete game, which has no scores. */
  place: number;
  score: number;
  pilotKills: number;
  deaths: number;
  titanKills: number;
  titansLost: number;
  npcKills: number;
  assists: number;
  /** Damage dealt to titans; null outside the titan modes (Titan Brawl, LTS). */
  titanDamage: number | null;
  bestStreak: number;
  streaksOf5: number;
  streaksOf10: number;
  multiKills: number;
  gooseKills: number;
  /** Kills by weapon id (pilots, titans and AI together). */
  weapons: [string, number][];
  /**
   * Whether the game adds to the totals: not one with too few players. A game that does not is still listed and can
   * be opened. An incomplete game is counted, but never as a win or a loss.
   */
  counted: boolean;
}

/** Fewer players than this on the final scoreboard and a game is taken for a private or test match. */
export const MIN_COUNTED_PLAYERS = 8;

/** The summary of a report about the player whose game it is. */
export function summarize(report: MatchReport): MatchSummary {
  const me = report.rows.find((r) => r.name === report.localName);
  // Without a final scoreboard, everyone who was in the game says how big it was.
  const players = report.rows.length + (report.result === 'incomplete' ? report.leavers.length : 0);
  return {
    version: STATS_VERSION,
    source: report.source,
    id: report.id,
    startedAt: report.startedAt,
    map: report.map,
    mode: report.mode,
    result: report.result,
    joinedLate: report.joinedLate,
    custom: report.custom,
    scoreUs: report.scoreUs,
    scoreThem: report.scoreThem,
    durationSec: Math.round(report.durationSec),
    players,
    place: report.result === 'incomplete' ? 0 : (me?.place ?? report.rows.length),
    score: me?.score ?? 0,
    pilotKills: me?.pilotKills ?? 0,
    deaths: me?.deaths ?? 0,
    titanKills: me?.titanKills ?? 0,
    titansLost: me?.titansLost ?? 0,
    npcKills: me?.npcKills ?? 0,
    assists: me?.assists ?? 0,
    titanDamage: me?.titanDamage ?? null,
    bestStreak: report.streak.best,
    streaksOf5: report.streak.fives,
    streaksOf10: report.streak.tens,
    multiKills: Object.values(report.multi).reduce((a, b) => a + b, 0),
    gooseKills: report.gooseKills,
    weapons: report.weapons.map((w) => [w.id, w.count]),
    counted: players >= MIN_COUNTED_PLAYERS,
  };
}

export interface GroupRecord {
  id: string;
  name: string;
  games: number;
  wins: number;
  losses: number;
  pilotKills: number;
  deaths: number;
}

/** A record with the game it was set in. */
export interface Best {
  value: number;
  id: string;
  map: string;
  startedAt: string;
}

export interface TrendPoint {
  /** Averages per game over the games in this point. */
  pilotKills: number;
  deaths: number;
  games: number;
}

export interface Totals {
  games: number;
  wins: number;
  losses: number;
  draws: number;
  /** Games left before the end: in the game count, kills and deaths, but neither won nor lost. */
  incomplete: number;
  pilotKills: number;
  deaths: number;
  titanKills: number;
  titansLost: number;
  npcKills: number;
  assists: number;
  /** Damage dealt to titans, over the games that keep it (Titan Brawl, LTS); `titanDamageGames` is how many. */
  titanDamage: number;
  titanDamageGames: number;
  /** Times first among everyone in the match, and times in the first three. */
  bestOfMatch: number;
  top3: number;
  gooseKills: number;
  streaksOf5: number;
  streaksOf10: number;
  multiKills: number;
  seconds: number;
  /** ISO time of the oldest game in these totals; null without games. */
  since: string | null;
  byMap: GroupRecord[];
  byMode: GroupRecord[];
  mostPilotKills: Best | null;
  longestStreak: Best | null;
  highestScore: Best | null;
  weapons: WeaponCount[];
  /** Oldest first; one point per `trendStep` games. */
  trend: TrendPoint[];
  trendStep: number;
}

/** Pilot kills per death; with no deaths, the kills themselves. */
export function killDeathRatio(kills: number, deaths: number): number {
  return kills / Math.max(deaths, 1);
}

/** Games per point of the trend: one for up to 10 games, 5 for up to 100, 50 beyond, as in the game's lobby panel. */
export function trendStepFor(games: number): number {
  return games <= 10 ? 1 : games <= 100 ? 5 : 50;
}

function groups(list: MatchSummary[], key: (g: MatchSummary) => string, name: (id: string) => string) {
  const map = new Map<string, GroupRecord>();
  for (const g of list) {
    const id = key(g);
    const rec = map.get(id) ?? { id, name: name(id), games: 0, wins: 0, losses: 0, pilotKills: 0, deaths: 0 };
    rec.games++;
    if (g.result === 'win') rec.wins++;
    if (g.result === 'loss') rec.losses++;
    rec.pilotKills += g.pilotKills;
    rec.deaths += g.deaths;
    map.set(id, rec);
  }
  return [...map.values()].sort((a, b) => b.games - a.games || a.name.localeCompare(b.name));
}

function best(list: MatchSummary[], value: (g: MatchSummary) => number): Best | null {
  let top: MatchSummary | null = null;
  for (const g of list) if (!top || value(g) > value(top)) top = g;
  return top && { value: value(top), id: top.id, map: top.map, startedAt: top.startedAt };
}

/** The counted games among `list`, oldest first. */
export function countedGames(list: MatchSummary[]): MatchSummary[] {
  return list.filter((g) => g.counted).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** The totals over these games. Pass one source's counted games only: EA and Revive are never added together. */
export function totals(list: MatchSummary[]): Totals {
  const games = [...list].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const sum = (value: (g: MatchSummary) => number) => games.reduce((a, g) => a + value(g), 0);

  const weaponCounts = new Map<string, number>();
  for (const g of games)
    for (const [id, n] of g.weapons) weaponCounts.set(id, (weaponCounts.get(id) ?? 0) + n);

  const trendStep = trendStepFor(games.length);
  const trend: TrendPoint[] = [];
  // Whole groups counted from the newest game back, so the last point is always the latest games.
  for (let end = games.length; end > 0; end -= trendStep) {
    const part = games.slice(Math.max(0, end - trendStep), end);
    trend.unshift({
      pilotKills: part.reduce((a, g) => a + g.pilotKills, 0) / part.length,
      deaths: part.reduce((a, g) => a + g.deaths, 0) / part.length,
      games: part.length,
    });
  }

  return {
    games: games.length,
    wins: games.filter((g) => g.result === 'win').length,
    losses: games.filter((g) => g.result === 'loss').length,
    draws: games.filter((g) => g.result === 'draw').length,
    incomplete: games.filter((g) => g.result === 'incomplete').length,
    pilotKills: sum((g) => g.pilotKills),
    deaths: sum((g) => g.deaths),
    titanKills: sum((g) => g.titanKills),
    titansLost: sum((g) => g.titansLost),
    npcKills: sum((g) => g.npcKills),
    assists: sum((g) => g.assists),
    titanDamage: sum((g) => g.titanDamage ?? 0),
    titanDamageGames: games.filter((g) => g.titanDamage !== null).length,
    bestOfMatch: games.filter((g) => g.place === 1).length,
    // An incomplete game has no place (0) and is in neither.
    top3: games.filter((g) => g.place >= 1 && g.place <= 3).length,
    gooseKills: sum((g) => g.gooseKills),
    streaksOf5: sum((g) => g.streaksOf5),
    streaksOf10: sum((g) => g.streaksOf10),
    multiKills: sum((g) => g.multiKills),
    seconds: sum((g) => g.durationSec),
    since: games[0]?.startedAt ?? null,
    byMap: groups(games, (g) => g.map, mapName),
    byMode: groups(games, (g) => g.mode, modeName),
    mostPilotKills: best(games, (g) => g.pilotKills),
    longestStreak: best(games, (g) => g.bestStreak),
    highestScore: best(games, (g) => g.score),
    weapons: [...weaponCounts]
      .map(([id, count]) => ({ id, name: weaponName(id), count, titan: isTitanWeapon(id) }))
      .sort((a, b) => b.count - a.count),
    trend,
    trendStep,
  };
}
