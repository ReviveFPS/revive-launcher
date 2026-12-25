// A match turned into what its page shows: the scoreboard with titans lost and net score, one player's kills and
// deaths in order, their streaks and other callouts, head to head, and the score with the win chance. Every counting
// rule lives here, so an EA game and a Revive game are counted the same way.
import type { BoardRow, Kill, Match, MatchResult, MatchSource, WeaponAccuracy } from './model';
import { isTitanWeapon, mapName, modeName, weaponName } from './names';
import { WIN_CHANCE_MODEL, winChance } from './winchance';

/**
 * Bump when a rule changes what a report or a summary holds: stored summaries from an older version are rebuilt.
 */
export const STATS_VERSION = 13;

/** Frags within this many seconds of the one before make a multi-kill (double, triple, ...). */
export const MULTI_KILL_GAP_SEC = 4;
/** Attrition's net score takes this off the score per death and per titan lost. */
export const NET_PER_DEATH = 5;
export const NET_PER_TITAN_LOST = 10;
/** World units (inches) to meters. */
const METERS = 0.0254;
/** Kills whose distance says nothing about aim: melee, stomps, executions, grapple and the Sword Core lunge. */
const CONTACT_KILL = /melee|execution|titan_step|shift_core|grapple/;

/** How far the kill was, in meters; null when a position is missing or it was a contact kill. */
export function killDistanceM(e: Pick<FocusEvent, 'weapon' | 'victim' | 'attacker'>): number | null {
  if (!e.victim || !e.attacker || CONTACT_KILL.test(e.weapon)) return null;
  return Math.hypot(e.victim.x - e.attacker.x, e.victim.y - e.attacker.y) * METERS;
}

/** The most fight positions a report carries for the map's footprint. */
const MAX_FIGHTS = 420;

export interface ReportRow {
  name: string;
  team: number;
  score: number;
  /** Attrition only: score minus 5 per death and 10 per titan lost. Null in other modes and incomplete matches. */
  net: number | null;
  pilotKills: number;
  deaths: number;
  titanKills: number;
  /** Titans destroyed by someone else. A titan destroyed by its own owner does not count. */
  titansLost: number;
  npcKills: number;
  assists: number;
  /** Damage dealt to titans; null outside the titan modes (Titan Brawl, LTS). */
  titanDamage: number | null;
  /** Place among everyone on the final scoreboard, by score; 1 is the best of the match. 0 for a leaver. */
  place: number;
}

export interface LeaverReportRow extends ReportRow {
  /** When they left (a time); null when the recorder did not keep it. */
  leftAt: number | null;
}

/** frag: a kill on a human pilot, on foot or in a titan. titan: a titan destroyed. ai: an AI kill. */
export type Lane = 'frag' | 'titan' | 'ai' | 'death';

export interface FocusEvent {
  t: number;
  lane: Lane;
  weapon: string;
  weaponName: string;
  /** The other side: the victim of a kill (a name, or the kind of AI), the killer at a death. */
  who: string;
  headshot: boolean;
  goose: boolean;
  /** The killer was in a titan, or was an auto-titan. */
  byTitan: boolean;
  firstHit: '' | 'me' | 'them';
  /** In the evac, after the match was decided: shown, never counted. */
  evac: boolean;
  /** Where the victim and the attacker stood; null when the recorder did not know. */
  victim: { x: number; y: number } | null;
  attacker: { x: number; y: number } | null;
}

export interface RosterEvent {
  t: number;
  /** start: who was in when the record starts (play starting, or the recording player joining late). */
  kind: 'start' | 'joined' | 'left';
  /** Who joined or left; for `start`, the recording player. */
  name: string;
  /** Their side, from the recording player's view; '' when their team is not known. */
  side: '' | 'us' | 'them';
  /** Players on the recording player's team and on the other side, right after it. */
  us: number;
  them: number;
  evac: boolean;
}

export interface NameCount {
  name: string;
  count: number;
}

export interface WeaponCount {
  id: string;
  name: string;
  count: number;
  titan: boolean;
}

export interface FlowPoint {
  t: number;
  us: number;
  them: number;
  /** The chance `us` wins, 0 to 1; null where the mode has no model. */
  chance: number | null;
}

export interface MatchReport {
  version: number;
  source: MatchSource;
  id: string;
  startedAt: string;
  map: string;
  mapName: string;
  mode: string;
  modeName: string;
  /** Whether times are the match's own clock; when not, they count from the first line of the record. */
  clockKnown: boolean;
  /** The time the record starts at: 0, or how far in the match was when the player came in (known clock only). */
  startSec: number;
  /** Seconds played, from `startSec` until the match was decided (or the player left). */
  durationSec: number;
  /** Where the evac's record ends (a time); null without one. */
  evacEndSec: number | null;
  /** The player the events, callouts, weapons and head to head are about. */
  focus: string;
  /** The player whose game this is; the result and `us` are their team's. */
  localName: string;
  localTeam: number;
  result: MatchResult;
  /** The recording player came into a match already under way. */
  joinedLate: boolean;
  /** A custom game (private match), where the recorder knows. */
  custom: boolean;
  scoreUs: number;
  scoreThem: number;
  /** Each team's titan time (see `titanSeconds`); null when the recorder did not count titans. */
  titanSeconds: TitanSeconds | null;
  /** Everyone on the final scoreboard, best score first. */
  rows: ReportRow[];
  /**
   * Everyone who left before the match's end, most pilot kills first, with what the recorder counted until then: no
   * score, net, titan damage or place.
   */
  leavers: LeaverReportRow[];
  /** The focused player's kills and deaths, in order, until the match was decided. */
  events: FocusEvent[];
  /** The same in the evac: shown, never counted. */
  evacEvents: FocusEvent[];
  /**
   * The line-up when the record starts, then every join and leave, each with the team sizes right after it; the
   * evac's marked. Empty when the recorder did not keep the players. The same whoever is in focus.
   */
  roster: RosterEvent[];
  /** Frags in one life: the best run, and how many runs reached 5 and 10. */
  streak: { best: number; fives: number; tens: number };
  /** Multi-kills by size: `{ 2: 3, 3: 1 }` is three doubles and a triple. */
  multi: Record<number, number>;
  lives: number;
  longestLifeSec: number;
  /** Meters; 0 without a frag that has both positions. */
  longestKillM: number;
  averageKillM: number;
  /** Whom the focused player killed most, and who killed them most. */
  target: NameCount | null;
  nemesis: NameCount | null;
  gooseKills: number;
  /** Fights with a pilot where the recorder knows who hit first, and how many of them the focused player started. */
  firstHit: { mine: number; known: number };
  weapons: WeaponCount[];
  flow: FlowPoint[];
  winChanceModel: string | null;
  /** The focused player's team down the side, the other team across; each cell their kills on and deaths to. */
  headToHead: { opponents: string[]; rows: { name: string; cells: { kills: number; deaths: number }[] }[] };
  /** Where fights happened, everyone's: `[x, y]` pairs for the map's footprint. */
  fights: [number, number][];
  /**
   * The recording player's shots and hits per weapon (see `WeaponAccuracy`). Null for a game without them and when
   * the report is about another player: the recorder only sees its own shots.
   */
  accuracy: AccuracyReport | null;
}

export interface AccuracyRow extends WeaponAccuracy {
  name: string;
  /** A titan's gun: its misses are as a titan. */
  titanWeapon: boolean;
  /** Shots that hit nothing. */
  misses: number;
  /** Its hits were not counted (a projectile weapon in accuracy schema 1 or 2): its hits, misses and percentages mean nothing. */
  hitsMissing: boolean;
}

/**
 * Weapons whose shots fly as projectiles. Accuracy schema 1 counted none of their hits (in testing,
 * Tone's 40mm 89 shots and 0 hits in a game of 12 kills with it): the client's damage event seems to come without the
 * weapon for them. From the game's weapon files: every main weapon with a `bolt_hitsize`, and the launchers.
 */
const PROJECTILE_WEAPONS = new Set([
  'mp_weapon_arc_launcher',
  'mp_weapon_doubletake',
  'mp_weapon_epg',
  'mp_weapon_lstar',
  'mp_weapon_mastiff',
  'mp_weapon_shotgun_doublebarrel',
  'mp_weapon_shotgun_pistol',
  'mp_weapon_sniper',
  'mp_weapon_wingman_n',
  'mp_weapon_mgl',
  'mp_weapon_pulse_lmg',
  'mp_weapon_rocket_launcher',
  'mp_weapon_smr',
  'mp_weapon_softball',
  'mp_titanweapon_leadwall',
  'mp_titanweapon_meteor',
  'mp_titanweapon_particle_accelerator',
  'mp_titanweapon_predator_cannon',
  'mp_titanweapon_sniper',
  'mp_titanweapon_sticky_40mm',
  'mp_titanweapon_xo16',
  'mp_titanweapon_rocketeer_rocketstream',
]);

export interface ShotTotal {
  shots: number;
  shotsHit: number;
  misses: number;
}

export interface AccuracyReport {
  /** False when the summary was written after the player left, from counts up to a second old. */
  complete: boolean;
  /** Most shots first. */
  rows: AccuracyRow[];
  /** All pilot weapons, and all titan weapons, leaving out the rows with hits missing. */
  asPilot: ShotTotal;
  asTitan: ShotTotal;
  /** Some rows have hits missing. */
  hitsMissing: boolean;
  /** Some rows have ranges counting pilots only (accuracy schema 6 on; 4 and 5 mixed in AI and titans, so they are not shown). */
  byRange: boolean;
}

function accuracyReport(match: Match): AccuracyReport | null {
  if (!match.accuracy) return null;
  const rows = match.accuracy.weapons.map((w): AccuracyRow => ({
    ...w,
    name: weaponName(w.weapon),
    titanWeapon: isTitanWeapon(w.weapon),
    misses: Math.max(0, w.shots - w.shotsHit),
    hitsMissing: match.accuracy!.schema < 3 && PROJECTILE_WEAPONS.has(w.weapon),
  }));
  const total = (titan: boolean): ShotTotal => {
    const of = rows.filter((r) => r.titanWeapon === titan && !r.hitsMissing);
    return {
      shots: of.reduce((n, r) => n + r.shots, 0),
      shotsHit: of.reduce((n, r) => n + r.shotsHit, 0),
      misses: of.reduce((n, r) => n + r.misses, 0),
    };
  };
  return {
    complete: match.accuracy.complete,
    rows,
    asPilot: total(false),
    asTitan: total(true),
    hitsMissing: rows.some((r) => r.hitsMissing),
    byRange: match.accuracy!.schema >= 6 && rows.some((r) => r.ranges !== null && !r.hitsMissing),
  };
}

/** Titan-seconds of the recording player's team (`us`) and of the other side. */
export interface TitanSeconds {
  us: number;
  them: number;
}

/**
 * Titan time, a team's "time of possession" in titans: every second of play, each titan the team has on the map
 * (piloted or auto-titan) adds one titan-second, so 6 titans for 10 seconds are 60. Counted while the match is in
 * play, until it was decided (or the player left); for a late join, from when the record starts. Null without titan
 * counts.
 */
export function titanSeconds(match: Match): TitanSeconds | null {
  const points = match.titans;
  if (!points) return null;
  const end = match.startSec + match.durationSec;
  let us = 0;
  let them = 0;
  points.forEach((p, i) => {
    const span = Math.max(0, Math.min(end, points[i + 1]?.t ?? end) - p.t);
    if (!p.play) return;
    us += p.us * span;
    them += p.them * span;
  });
  return { us: Math.round(us), them: Math.round(them) };
}

/** Joins and leaves as the timeline lists them, with how many were on each side after each one. */
function rosterEvents(match: Match): RosterEvent[] {
  if (!match.roster) return [];
  const present = new Map(match.roster.start.map((p) => [p.name, p.team]));
  // Teams 0 and 1 (none yet, spectators) are no side.
  const side = (team: number): RosterEvent['side'] =>
    team === match.localTeam ? 'us' : team >= 2 ? 'them' : '';
  const sizes = () => {
    const count = { us: 0, them: 0 };
    for (const team of present.values()) {
      const s = side(team);
      if (s) count[s]++;
    }
    return count;
  };
  const events: RosterEvent[] = [
    { t: match.startSec, kind: 'start', name: match.localName, side: 'us', ...sizes(), evac: false },
  ];
  for (const c of match.roster.changes) {
    if (c.joined) present.set(c.name, c.team);
    else present.delete(c.name);
    events.push({
      t: c.t,
      kind: c.joined ? 'joined' : 'left',
      name: c.name,
      side: side(c.team),
      ...sizes(),
      evac: c.evac,
    });
  }
  return events;
}

const isHuman = (type: string) => type === 'pilot' || type === 'titan';

/** A kill on a human player, in a line that is not the separate titan-kill credit. */
function isFrag(k: Kill): boolean {
  return !k.titanKill && isHuman(k.victimType) && k.victim !== '';
}

function countBy<T>(items: T[], key: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return counts;
}

function top(counts: Map<string, number>): NameCount | null {
  let best: NameCount | null = null;
  for (const [name, count] of counts) if (name && (!best || count > best.count)) best = { name, count };
  return best;
}

/** The final scoreboard's rows, and the leavers'. */
function scoreboard(match: Match): Pick<MatchReport, 'rows' | 'leavers'> {
  const lost = new Map<string, number>();
  for (const k of match.kills) {
    const titan = k.victimType === 'titan' || k.victimType === 'auto_titan';
    if (!k.titanKill && titan && k.victim && k.attacker !== k.victim) {
      lost.set(k.victim, (lost.get(k.victim) ?? 0) + 1);
    }
  }
  const toRow = (r: BoardRow, scored: boolean): ReportRow => {
    const titansLost = lost.get(r.name) ?? 0;
    return {
      name: r.name,
      team: r.team,
      score: r.score,
      net:
        match.mode === 'aitdm' && scored
          ? r.score - NET_PER_DEATH * r.deaths - NET_PER_TITAN_LOST * titansLost
          : null,
      pilotKills: r.pilotKills,
      deaths: r.deaths,
      titanKills: r.titanKills,
      titansLost,
      npcKills: r.npcKills,
      assists: r.assists,
      titanDamage: r.titanDamage,
      place: 0,
    };
  };
  const rows = match.board.map((r) => toRow(r, match.result !== 'incomplete'));
  rows.sort((a, b) => b.score - a.score);
  rows.forEach((row, i) => (row.place = i + 1));
  return { rows, leavers: match.leavers.map((r) => ({ ...toRow(r, false), leftAt: r.leftAt })) };
}

/** The focused player's part in each of `kills`, as one list in time order. */
function focusEvents(match: Match, kills: Kill[], focus: string): FocusEvent[] {
  // The recorder marks its own player's part in each line, which also covers their auto-titan's kills. For anyone
  // else the names decide.
  const local = focus === match.localName && match.kills.some((k) => k.local !== '');
  const events: FocusEvent[] = [];
  for (const k of kills) {
    const killed = local ? k.local === 'victim' : k.victim === focus && isHuman(k.victimType);
    const did = local ? k.local === 'attacker' || k.local === 'pet' : k.attacker === focus;
    let lane: Lane;
    if (killed) {
      // A lost titan is not a death; the pilot's own death has its own line.
      if (k.titanKill) continue;
      lane = 'death';
    } else if (!did) continue;
    else if (k.titanKill) lane = 'titan';
    else if (isFrag(k)) lane = 'frag';
    // Left out: titans without a pilot (counted by their titan-kill line), holo decoys and the world.
    else if (['auto_titan', 'titan', 'world', 'player_decoy'].includes(k.victimType)) continue;
    else lane = 'ai';
    events.push({
      t: k.t,
      lane,
      weapon: k.weapon,
      weaponName: weaponName(k.weapon),
      who: lane === 'death' ? k.attacker || k.attackerType : k.victim || k.victimType,
      headshot: k.headshot,
      goose: k.goose,
      byTitan: isTitanWeapon(k.weapon) || k.local === 'pet' || k.attackerType === 'auto_titan',
      firstHit: k.firstHit,
      evac: k.evac,
      victim: k.vx !== null && k.vy !== null ? { x: k.vx, y: k.vy } : null,
      attacker: k.ax !== null && k.ay !== null ? { x: k.ax, y: k.ay } : null,
    });
  }
  return events;
}

/**
 * The page of one match. `focus`: the player it is about, by name; the recording player when left out or unknown.
 */
export function buildReport(whole: Match, focus?: string): MatchReport {
  // Everything counted works on the match until it was decided; the evac is only shown.
  const match = { ...whole, kills: whole.kills.filter((k) => !k.evac) };
  const { rows, leavers } = scoreboard(match);
  const everyone = [...rows, ...leavers];
  const who = focus && everyone.some((r) => r.name === focus) ? focus : match.localName;
  const focusTeam = everyone.find((r) => r.name === who)?.team ?? match.localTeam;
  const events = focusEvents(match, match.kills, who);
  const evacEvents = focusEvents(
    match,
    whole.kills.filter((k) => k.evac),
    who,
  );
  // A leaver's last life ends when they left.
  const endSec = leavers.find((r) => r.name === who)?.leftAt ?? match.startSec + match.durationSec;
  const frags = events.filter((e) => e.lane === 'frag');
  const deaths = events.filter((e) => e.lane === 'death');

  // Streaks, multi-kills and lives, in one pass.
  let run = 0;
  let best = 0;
  let fives = 0;
  let tens = 0;
  let chain = 1;
  let lastFrag = -Infinity;
  let lifeStart = match.startSec;
  const multi: Record<number, number> = {};
  const lifeLengths: number[] = [];
  const endRun = () => {
    if (run >= 5) fives++;
    if (run >= 10) tens++;
    run = 0;
  };
  const endChain = () => {
    if (chain >= 2) multi[chain] = (multi[chain] ?? 0) + 1;
    chain = 1;
  };
  for (const e of events) {
    if (e.lane === 'death') {
      endRun();
      lifeLengths.push(e.t - lifeStart);
      lifeStart = e.t;
    } else if (e.lane === 'frag') {
      run++;
      best = Math.max(best, run);
      if (e.t - lastFrag <= MULTI_KILL_GAP_SEC) chain++;
      else endChain();
      lastFrag = e.t;
    }
  }
  endRun();
  endChain();
  lifeLengths.push(endSec - lifeStart);

  // Only the recording player's own kills: their client keeps a far-off player's last known place, so anyone else's
  // kill distance is a guess.
  const distances =
    who === match.localName ? frags.map(killDistanceM).filter((d): d is number => d !== null) : [];
  // "First hit" is the recording player's view of their own fights; it says nothing about anyone else's.
  const fights = who === match.localName ? [...frags, ...deaths].filter((e) => e.firstHit !== '') : [];

  const weaponCounts = countBy(
    events.filter((e) => e.lane !== 'death'),
    (e) => e.weapon,
  );
  const weapons = [...weaponCounts]
    .map(([id, count]) => ({ id, name: weaponName(id), count, titan: isTitanWeapon(id) }))
    .sort((a, b) => b.count - a.count);

  // Head to head: every pair of players, from the frags the recorder heard about.
  const pairs = countBy(
    match.kills.filter((k) => isFrag(k) && k.attacker !== '' && k.attacker !== k.victim),
    (k) => `${k.attacker}\n${k.victim}`,
  );
  const mine = rows.filter((r) => r.team === focusTeam);
  const theirs = rows.filter((r) => r.team !== focusTeam);
  const headToHead = {
    opponents: theirs.map((r) => r.name),
    rows: mine.map((a) => ({
      name: a.name,
      cells: theirs.map((b) => ({
        kills: pairs.get(`${a.name}\n${b.name}`) ?? 0,
        deaths: pairs.get(`${b.name}\n${a.name}`) ?? 0,
      })),
    })),
  };

  const chances = winChance(match.mode, match.score, match.result);
  const flow = match.score.map((p, i) => ({ ...p, chance: chances?.[i] ?? null }));

  const points: [number, number][] = [];
  for (const k of match.kills) {
    if (k.titanKill) continue;
    if (k.vx !== null && k.vy !== null) points.push([k.vx, k.vy]);
    if (k.ax !== null && k.ay !== null) points.push([k.ax, k.ay]);
  }
  const step = Math.max(1, Math.ceil(points.length / MAX_FIGHTS));

  return {
    version: STATS_VERSION,
    source: match.source,
    id: match.id,
    startedAt: match.startedAt,
    map: match.map,
    mapName: mapName(match.map),
    mode: match.mode,
    modeName: modeName(match.mode),
    clockKnown: match.clockKnown,
    startSec: match.startSec,
    durationSec: match.durationSec,
    evacEndSec: match.evacEndSec,
    focus: who,
    localName: match.localName,
    localTeam: match.localTeam,
    result: match.result,
    joinedLate: match.joinedLate,
    custom: match.custom,
    scoreUs: match.scoreUs,
    scoreThem: match.scoreThem,
    titanSeconds: titanSeconds(match),
    rows,
    leavers,
    events,
    evacEvents,
    roster: rosterEvents(whole),
    streak: { best, fives, tens },
    multi,
    lives: lifeLengths.length,
    longestLifeSec: Math.max(...lifeLengths),
    longestKillM: distances.length ? Math.max(...distances) : 0,
    averageKillM: distances.length ? distances.reduce((a, b) => a + b, 0) / distances.length : 0,
    target: top(countBy(frags, (e) => e.who)),
    nemesis: top(countBy(deaths, (e) => e.who)),
    gooseKills: frags.filter((e) => e.goose).length,
    firstHit: { mine: fights.filter((e) => e.firstHit === 'me').length, known: fights.length },
    weapons,
    flow,
    winChanceModel: chances ? WIN_CHANCE_MODEL : null,
    headToHead,
    fights: points.filter((_, i) => i % step === 0),
    accuracy: who === match.localName ? accuracyReport(match) : null,
  };
}
