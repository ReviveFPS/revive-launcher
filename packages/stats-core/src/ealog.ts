// Reads one game out of the EA-mode log (R2Revive.Stats, <profile>/stats/r2revive_stats.jsonl): one JSON object per
// line, a game starting at its `game_start` line. The log has no match id. Times are the match's own clock where the
// lines carry it (`clock`, stats schema 3); older logs count from the line that says play started.
import type {
  Accuracy,
  BoardRow,
  Kill,
  LeaverRow,
  Match,
  MatchResult,
  Roster,
  RosterChange,
  ScorePoint,
  TargetHits,
  TitanPoint,
  WeaponAccuracy,
  RangeShots,
  WeaponRanges,
} from './model';
import { tracksTitanDamage } from './names';

export type LogLine = Record<string, unknown>;

/** The playlist the game plays custom games (private matches) on. */
const CUSTOM_PLAYLIST = 'private_match';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const pos = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function time(line: LogLine): number {
  const ms = Date.parse(str(line.ts));
  return Number.isNaN(ms) ? 0 : ms;
}

function boardRow(raw: unknown, mode: string): BoardRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as LogLine;
  const name = str(r.name);
  if (!name) return null;
  return {
    name,
    id: str(r.id) || null,
    team: num(r.team),
    // Attrition's scoreboard sorts by the Attrition score, which the log calls `assault`.
    score: mode === 'aitdm' ? num(r.assault) : num(r.score),
    pilotKills: num(r.pilot_kills),
    deaths: num(r.deaths),
    titanKills: num(r.titan_kills),
    npcKills: num(r.npc_kills),
    assists: num(r.assists),
    // Titan Brawl and LTS keep the damage to titans in `assault` (the game's titan damage column).
    titanDamage: tracksTitanDamage(mode) ? num(r.assault) : null,
  };
}

/** True for the line that starts a game. */
export function isGameStart(line: LogLine): boolean {
  return line.event === 'game_start';
}

/**
 * True for the line the stats mod writes when the game loads the lobby: the match before it is over, finished or left
 * (nothing is written on leaving a match itself). Logs from before the mod wrote it have none.
 */
export function isBackInLobby(line: LogLine): boolean {
  return line.event === 'lobby';
}

const isHuman = (type: string) => type === 'pilot' || type === 'titan';
/** Victims that are not AI: players, titans (counted by their titan-kill line), holo decoys and the world. */
const NOT_AI = ['pilot', 'titan', 'auto_titan', 'world', 'player_decoy'];

function emptyRow(name: string, team: number, id: string | null = null): BoardRow {
  return {
    name,
    id,
    team,
    score: 0,
    pilotKills: 0,
    deaths: 0,
    titanKills: 0,
    npcKills: 0,
    assists: 0,
    titanDamage: null,
  };
}

const byKills = (a: BoardRow, b: BoardRow) => b.pilotKills - a.pilotKills || a.deaths - b.deaths;

/**
 * A scoreboard worked out from the kills the log heard about, for the players the game's own does not have: everyone
 * in a game that never reached its end, and whoever left a finished one early. The game writes its scoreboard only at
 * the end, so there are no scores. Best first by pilot kills, then fewest deaths.
 */
function boardFromKills(start: LogLine, lines: LogLine[], localName: string): BoardRow[] {
  const rows = new Map<string, BoardRow>();
  const row = (name: string, team: number, id: string | null = null): BoardRow | null => {
    if (!name) return null;
    let r = rows.get(name);
    if (!r) {
      r = emptyRow(name, team, id);
      rows.set(name, r);
    }
    if (!r.team) r.team = team;
    if (!r.id) r.id = id;
    return r;
  };
  for (const p of Array.isArray(start.players) ? start.players : []) {
    if (p && typeof p === 'object')
      row(str((p as LogLine).name), num((p as LogLine).team), str((p as LogLine).id) || null);
  }
  row(localName, num(start.team), str(start.local_id) || null);

  for (const line of lines) {
    if (line.event === 'assist') {
      // `total` is the player's assists so far.
      const r = row(str(line.name), num(line.team));
      if (r) r.assists = Math.max(r.assists, num(line.total));
      continue;
    }
    if (line.event !== 'kill' && line.event !== 'titan_kill') continue;
    const victimType = str(line.victim_type);
    const attackerName = str(line.attacker);
    const victimName = str(line.victim);
    const attacker = row(attackerName, num(line.attacker_team));
    const victim =
      isHuman(victimType) || victimType === 'auto_titan' ? row(victimName, num(line.victim_team)) : null;
    const byOther = attackerName !== victimName;
    if (line.event === 'titan_kill') {
      if (attacker && byOther) attacker.titanKills++;
    } else if (victim && isHuman(victimType)) {
      // A pilot killed in their titan is one line with the titan as the victim: one death, one pilot kill.
      victim.deaths++;
      if (attacker && byOther) attacker.pilotKills++;
    } else if (attacker && !NOT_AI.includes(victimType)) {
      attacker.npcKills++;
    }
  }
  return [...rows.values()].sort(byKills);
}

const inPlay = (state: string) => state === 'Playing' || state === 'SuddenDeath';

function rangesOf(raw: unknown): WeaponRanges | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as LogLine;
  const one = (x: unknown): RangeShots => {
    const v = x && typeof x === 'object' ? (x as LogLine) : {};
    return { shots: num(v.shots), shotsHit: num(v.shots_hit), heads: num(v.head) };
  };
  return { short: one(r.short), medium: one(r.medium), long: one(r.long), none: one(r.none) };
}

function targetHits(raw: unknown, mark: 'head' | 'crit'): TargetHits {
  const r = raw && typeof raw === 'object' ? (raw as LogLine) : {};
  return { hits: num(r.hits), marks: num(r[mark]) };
}

/**
 * The recording player's accuracy, from the game's `accuracy` line: the stats mod writes one per game, after
 * `game_end`, or when the game was left, before the next `lobby` or `game_start` line. Most shots first.
 */
function accuracyOf(lines: LogLine[]): Accuracy | null {
  const line = lines.find((l) => l.event === 'accuracy');
  if (!line || !line.weapons || typeof line.weapons !== 'object') return null;
  const weapons: WeaponAccuracy[] = Object.entries(line.weapons as Record<string, unknown>).map(
    ([weapon, raw]) => {
      const w = raw && typeof raw === 'object' ? (raw as LogLine) : {};
      const other = w.other && typeof w.other === 'object' ? num((w.other as LogLine).hits) : 0;
      return {
        weapon,
        shots: num(w.shots),
        shotsHit: num(w.shots_hit),
        pilot: targetHits(w.pilot, 'head'),
        titan: targetHits(w.titan, 'crit'),
        autoTitan: targetHits(w.auto_titan, 'crit'),
        ai: targetHits(w.ai, 'head'),
        other,
        ranges: rangesOf(w.ranges),
      };
    },
  );
  weapons.sort((a, b) => b.shots - a.shots || b.shotsHit - a.shotsHit);
  return { complete: line.complete === true, schema: num(line.schema) || 1, weapons };
}

/**
 * Titans on the map, from the `score` lines (the stats mod counts each team's titans every 5 seconds and writes a line
 * when the score or a count changes) and the game states, from `from` until `to` (times on this PC). Before the first
 * count, no titans. Null when the log has no counts: written before the mod counted titans.
 */
function titanTimeline(
  lines: LogLine[],
  from: number,
  to: number,
  rel: (line: LogLine) => number,
  startSec: number,
): TitanPoint[] | null {
  if (!lines.some((l) => l.event === 'score' && typeof l.titans_us === 'number')) return null;
  const points: TitanPoint[] = [{ t: startSec, us: 0, them: 0, play: true }];
  for (const line of lines) {
    const at = time(line);
    if (at < from || at > to) continue;
    const last = points[points.length - 1]!;
    let next: TitanPoint;
    if (line.event === 'score' && typeof line.titans_us === 'number') {
      next = { ...last, us: num(line.titans_us), them: num(line.titans_them) };
    } else if (line.event === 'game_state') {
      next = { ...last, play: inPlay(str(line.state)) };
    } else continue;
    if (next.us === last.us && next.them === last.them && next.play === last.play) continue;
    next.t = Math.max(last.t, rel(line));
    // Two changes at the same moment are one.
    if (next.t === last.t) points[points.length - 1] = next;
    else points.push(next);
  }
  return points;
}

/** The name the game shows for a player still connecting, the recording player's own included: never a real player. */
const CONNECTING = 'unconnected';
/** A player who drops off the roster and is back within this long never left: the client lost sight of them. */
const ROSTER_BLIP_MS = 10_000;
/** Teams 0 (none yet) and 1 (spectators) say nothing about a side. */
const isTeam = (team: number) => team >= 2;

/** The players a line names with their team: what tells a player's team when their join line did not. */
function teamsNamed(line: LogLine): [string, number][] {
  const rows = (list: unknown) =>
    (Array.isArray(list) ? list : []).map((r): [string, number] => [
      str((r as LogLine | null)?.name),
      num((r as LogLine | null)?.team),
    ]);
  switch (line.event) {
    case 'game_start':
      return rows(line.players);
    case 'game_end':
      return rows(line.scoreboard);
    case 'player_join':
    case 'player_leave':
    case 'assist':
      return [[str(line.name), num(line.team)]];
    case 'titanfall':
    case 'eject':
      return [[str(line.player), num(line.team)]];
    case 'kill':
    case 'titan_kill':
      return [
        [str(line.attacker), num(line.attacker_team)],
        [str(line.victim), num(line.victim_team)],
      ];
    default:
      return [];
  }
}

/**
 * Who was in the match, from the stats mod's roster: the players at `game_start`, then `player_join` and
 * `player_leave` (the mod compares the players twice a second). Changes until `from` (times on this PC) make the line-up
 * the record starts with; after `to` there are none. The log's own noise is left out: the connecting placeholder, and a
 * player dropping off and back within seconds. A join often has no team yet (0) and the mod writes no line when the
 * game gives one, so a player's team is the first one a later line names them with.
 */
function rosterOf(
  lines: LogLine[],
  local: { name: string; team: number },
  from: number,
  decided: number,
  to: number,
  rel: (line: LogLine) => number,
): Roster | null {
  const start = lines[0]!;
  if (!Array.isArray(start.players)) return null;

  const seen = new Map<string, { at: number; team: number }[]>();
  for (const line of lines) {
    for (const [name, team] of teamsNamed(line)) {
      if (!name || !isTeam(team)) continue;
      const list = seen.get(name) ?? [];
      list.push({ at: time(line), team });
      seen.set(name, list);
    }
  }
  const teamAt = (name: string, at: number) => {
    const list = seen.get(name) ?? [];
    return (list.find((e) => e.at >= at) ?? list.at(-1))?.team ?? 0;
  };

  // The recording player is in from the start, whatever the log called them; their own leaving is never written.
  const real = (name: string) => name !== '' && name !== CONNECTING && name !== local.name;
  const present = new Map<string, number>([[local.name, local.team]]);
  for (const [name] of teamsNamed(start)) if (real(name)) present.set(name, teamAt(name, time(start)));

  const moves = lines.filter(
    (l) => (l.event === 'player_join' || l.event === 'player_leave') && real(str(l.name)) && time(l) <= to,
  );
  const blips = new Set<LogLine>();
  moves.forEach((left, i) => {
    if (left.event !== 'player_leave') return;
    const back = moves.slice(i + 1).find((l) => str(l.name) === str(left.name));
    if (back?.event === 'player_join' && time(back) - time(left) <= ROSTER_BLIP_MS) {
      blips.add(left);
      blips.add(back);
    }
  });

  let lineUp: Roster['start'] | null = null;
  const changes: RosterChange[] = [];
  for (const move of moves) {
    if (blips.has(move)) continue;
    const at = time(move);
    if (at > from && !lineUp) lineUp = [...present].map(([name, team]) => ({ name, team }));
    const name = str(move.name);
    const joined = move.event === 'player_join';
    const team = (joined ? undefined : present.get(name)) ?? teamAt(name, at);
    if (joined) present.set(name, team);
    else present.delete(name);
    if (lineUp) changes.push({ t: rel(move), name, team, joined, evac: at > decided });
  }
  return { start: lineUp ?? [...present].map(([name, team]) => ({ name, team })), changes };
}

/**
 * Everyone who was in the match, split into who was there at its end and who had left. `counted` has their numbers
 * from the kills; `final` is the game's own scoreboard, null for a game without an end, where the roster says who was
 * still in. Players who left before play started were never in the match.
 */
function splitLeavers(
  counted: BoardRow[],
  final: BoardRow[] | null,
  roster: Roster | null,
): { board: BoardRow[]; leavers: LeaverRow[] } {
  const rows = new Map(counted.filter((r) => r.name !== CONNECTING).map((r) => [r.name, r]));
  if (!roster) {
    if (!final) return { board: [...rows.values()], leavers: [] };
    const stayed = new Set(final.map((r) => r.name));
    const gone = [...rows.values()].filter((r) => !stayed.has(r.name));
    return { board: final, leavers: gone.map((r) => ({ ...r, leftAt: null })) };
  }
  const players = new Map(roster.start.map((p) => [p.name, p.team]));
  const leftAt = new Map<string, number>();
  for (const c of roster.changes) {
    if (c.evac) continue;
    players.set(c.name, c.team);
    if (c.joined) leftAt.delete(c.name);
    else leftAt.set(c.name, c.t);
  }
  const everyone = [...players]
    .map(([name, team]): BoardRow => {
      const r = rows.get(name) ?? emptyRow(name, team);
      return r.team ? r : { ...r, team };
    })
    .sort(byKills);
  const stayed = new Set(final?.map((r) => r.name) ?? [...players.keys()].filter((n) => !leftAt.has(n)));
  return {
    board: final ?? everyone.filter((r) => stayed.has(r.name)),
    leavers: everyone
      .filter((r) => !stayed.has(r.name))
      .map((r) => ({ ...r, leftAt: leftAt.get(r.name) ?? null })),
  };
}

/**
 * One game's lines (the first is its `game_start`) as a match. A game that never reached its end (the player left, or
 * the game closed) is an incomplete match. Null for a game that cannot be shown: play never started, or the player is
 * not on its final scoreboard.
 */
export function readEAGame(all: LogLine[]): Match | null {
  // The game's lines stop where the player is back in the lobby; what follows (the lobby, a later launch) is not it.
  const back = all.findIndex(isBackInLobby);
  const lines = back === -1 ? all : all.slice(0, back);
  const start = lines[0];
  if (!start || !isGameStart(start)) return null;
  const found = lines.find((l) => l.event === 'game_end');
  const end = found && Array.isArray(found.scoreboard) ? found : null;
  const playing =
    lines.find((l) => l.event === 'game_state' && l.state === 'Playing') ??
    (start.state === 'Playing' ? start : undefined);
  if (!end && !playing) return null;

  const mode = str(start.mode);
  const localId = str(start.local_id);
  let final: BoardRow[] | null = null;
  let counted: BoardRow[];
  let me: BoardRow | undefined;
  if (end) {
    final = (end.scoreboard as unknown[])
      .map((r) => boardRow(r, mode))
      .filter((r): r is BoardRow => r !== null);
    me = (localId && final.find((r) => r.id === localId)) || final.find((r) => r.name === str(start.local));
    counted = boardFromKills(
      start,
      lines.filter((l) => time(l) <= time(end)),
      me?.name ?? '',
    );
  } else {
    // The log marks the recording player's part in each kill, so their name comes from there where it can: the
    // start line can call them "unconnected".
    const marked = lines.find((l) => l.local === 'attacker' || l.local === 'victim');
    const localName = marked
      ? str(marked.local === 'attacker' ? marked.attacker : marked.victim)
      : str(start.local);
    counted = boardFromKills(start, lines, localName);
    me = counted.find((r) => r.name === localName);
  }
  if (!me) return null;

  const t0 = time(playing ?? start);
  const tEnd = time(end ?? lines[lines.length - 1]!);
  // The match's own clock, from the first line after play started that carries it (logs since stats schema 3): the
  // offset that turns this PC's times into it. Without one, times count from when play started for this client, which
  // for a late join is when it came in.
  const clocked = lines.find((l) => typeof l.clock === 'number' && time(l) >= t0);
  const clockKnown = clocked !== undefined;
  const offset = clocked ? Math.max(0, num(clocked.clock) - (time(clocked) - t0) / 1000) : 0;
  const rel = (line: LogLine) => Math.round(((time(line) - t0) / 1000 + offset) * 10) / 10;
  // The evac: from the end of the match until the game moves to the post-match screen.
  const postmatch = end
    ? lines.find((l) => l.event === 'game_state' && l.state === 'Postmatch' && time(l) > tEnd)
    : undefined;
  const tEvacEnd = end ? time(postmatch ?? lines[lines.length - 1]!) : tEnd;

  const kills: Kill[] = [];
  const score: ScorePoint[] = [];
  for (const line of lines) {
    // The match is decided at `game_end`; what follows is the evac: its kills are shown but count for nothing.
    const evac = time(line) > tEnd;
    if (time(line) > tEvacEnd || (evac && line.event !== 'kill' && line.event !== 'titan_kill')) continue;
    if (line.event === 'kill' || line.event === 'titan_kill') {
      const local = str(line.local);
      const firstHit = str(line.first_hit);
      kills.push({
        t: rel(line),
        titanKill: line.event === 'titan_kill',
        attacker: str(line.attacker),
        attackerType: str(line.attacker_type),
        victim: str(line.victim),
        victimType: str(line.victim_type),
        weapon: str(line.weapon),
        headshot: line.headshot === true,
        goose: line.goose === true,
        firstHit: firstHit === 'me' || firstHit === 'them' ? firstHit : '',
        local: local === 'attacker' || local === 'victim' || local === 'pet' ? local : '',
        evac,
        ax: pos(line.attacker_x),
        ay: pos(line.attacker_y),
        vx: pos(line.victim_x),
        vy: pos(line.victim_y),
      });
    } else if (line.event === 'score') {
      if (time(line) >= t0) score.push({ t: rel(line), us: num(line.score_us), them: num(line.score_them) });
    }
  }
  kills.sort((a, b) => a.t - b.t);
  const durationSec = Math.max(1, (tEnd - t0) / 1000);
  const startSec = Math.round(offset * 10) / 10;
  const endSec = Math.round((startSec + durationSec) * 10) / 10;
  // Without an end, the score is the last one heard before the player left.
  const last = end ?? lines.findLast((l) => l.event === 'score');
  const scoreUs = num(last?.score_us);
  const scoreThem = num(last?.score_them);
  if (end || score.length === 0) score.push({ t: endSec, us: scoreUs, them: scoreThem });
  // Every match starts at 0 to 0, so a first score above that means the player came in part way.
  const firstScore = lines.find((l) => l.event === 'score');
  const joinedLate =
    (!!firstScore && num(firstScore.score_us) + num(firstScore.score_them) > 0) || startSec > 30;

  const roster = rosterOf(lines, { name: me.name, team: me.team }, t0, tEnd, tEvacEnd, rel);
  const { board, leavers } = splitLeavers(counted, final, roster);
  const result = end ? str(end.result) : 'incomplete';
  return {
    source: 'ea',
    // A session is one run of the game and can hold many games, so the game's own start time names it.
    id: `ea-${str(start.ts)}`,
    startedAt: str(start.ts),
    map: str(start.map),
    mode,
    localName: me.name,
    localId: me.id,
    localTeam: me.team,
    clockKnown,
    startSec,
    durationSec,
    evacEndSec: end && tEvacEnd - tEnd >= 1000 ? rel(postmatch ?? lines[lines.length - 1]!) : null,
    result: (result === 'win' || result === 'loss' || result === 'incomplete'
      ? result
      : 'draw') as MatchResult,
    joinedLate,
    custom: str(start.playlist) === CUSTOM_PLAYLIST,
    scoreUs,
    scoreThem,
    board,
    leavers,
    kills,
    score,
    titans: titanTimeline(lines, t0, tEnd, rel, startSec),
    roster,
    accuracy: accuracyOf(lines),
  };
}
