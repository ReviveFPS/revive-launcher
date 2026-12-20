// One description of a match, whatever recorded it. The readers (ealog.ts now, the server's events later) fill it;
// the rules (report.ts, totals.ts) only ever read this.

/** revive: the Revive servers' record. ea: the log R2Revive.Stats writes on this PC in EA mode. */
export type MatchSource = 'revive' | 'ea';

/** incomplete: the player left (or the game closed) before the match was decided, so it has no result. */
export type MatchResult = 'win' | 'loss' | 'draw' | 'incomplete';

/** One scoreboard row, as the game showed it when the match was decided. */
export interface BoardRow {
  name: string;
  /** The player's EA id; the EA log has it for few players besides the one playing. */
  id: string | null;
  team: number;
  /** The mode's scoreboard score (Attrition: the Attrition score). 0 in an incomplete match: the game never said. */
  score: number;
  pilotKills: number;
  deaths: number;
  titanKills: number;
  npcKills: number;
  assists: number;
  /** Damage dealt to titans (pilot and auto-titans), in modes that keep it (Titan Brawl, LTS); null in others. */
  titanDamage: number | null;
}

/**
 * A player who left before the match was decided (or before the recording player left). The game's scoreboard drops
 * them, so their numbers are counted from what the recorder heard: no score and no titan damage.
 */
export interface LeaverRow extends BoardRow {
  /** When they left, on the match's time (as `Kill.t`); null when the recorder did not keep the players. */
  leftAt: number | null;
}

/**
 * A kill the recorder heard about. Times are seconds on the match's clock (since play started) where the recorder knew
 * it, otherwise seconds since its record of the match began (see `Match.clockKnown`); positions are world units.
 */
export interface Kill {
  t: number;
  /** A titan was destroyed (the game's titan-kill credit), as opposed to something dying. */
  titanKill: boolean;
  /** A player's name; empty for AI and the world. */
  attacker: string;
  /** pilot, titan, auto_titan, grunt, spectre, stalker, reaper, tick, world, ... */
  attackerType: string;
  /** For a titan or auto-titan: its owner's name. Empty for AI. */
  victim: string;
  victimType: string;
  weapon: string;
  headshot: boolean;
  /** The victim had just ejected from a titan. */
  goose: boolean;
  /** Who landed the first hit in this fight, where the recorder knows: the recording player or the other one. */
  firstHit: '' | 'me' | 'them';
  /** The recording player's part in it: `pet` is their auto-titan's kill. Empty when they had none. */
  local: '' | 'attacker' | 'victim' | 'pet';
  /** In the evac, after the match was decided: shown, never counted. */
  evac: boolean;
  ax: number | null;
  ay: number | null;
  vx: number | null;
  vy: number | null;
}

export interface ScorePoint {
  t: number;
  us: number;
  them: number;
}

/** A player in the match and their team; 0 when the recorder never learned it. */
export interface RosterPlayer {
  name: string;
  team: number;
}

/** A player joining or leaving the match, at `t` on the match's time (as `Kill.t`). */
export interface RosterChange extends RosterPlayer {
  t: number;
  joined: boolean;
  /** In the evac, after the match was decided. */
  evac: boolean;
}

/** Who was in the match: everyone present when the record starts (`Match.startSec`), then each join and leave. */
export interface Roster {
  start: RosterPlayer[];
  changes: RosterChange[];
}

/**
 * Titans on the map from `t` until the next point: per team, every player in their titan and every player's
 * auto-titan. `play` is false while the match is not in play (between rounds), which counts for no titan time.
 */
export interface TitanPoint {
  t: number;
  us: number;
  them: number;
  play: boolean;
}

export interface Match {
  source: MatchSource;
  /** Unique within its source. */
  id: string;
  /** ISO time the recording started. */
  startedAt: string;
  map: string;
  mode: string;
  /** The recording player (EA), or the player the page was asked for (Revive). */
  localName: string;
  /** That player's EA id, where the recorder knows it. A name can change; the id does not. */
  localId: string | null;
  localTeam: number;
  /**
   * Whether times are the match's own clock. Logs from before the stats mod wrote it count from the first line, which
   * for a late join is not the start of play.
   */
  clockKnown: boolean;
  /** The time of the first line of the record: 0, or for a late join with a known clock, how far in the match was. */
  startSec: number;
  /**
   * Seconds played: from `startSec` until the match was decided, or for an incomplete one until the player left.
   * Nothing after that is in `score`, and the only kills after it are marked `evac`.
   */
  durationSec: number;
  /** Where the record of the evac ends (the time, not a length); null when there was none (incomplete, round modes). */
  evacEndSec: number | null;
  /** The result for `localTeam`; `us` in the scores is that team. */
  result: MatchResult;
  /** The player came into a match already under way. */
  joinedLate: boolean;
  /** A custom game (private match). False when the recorder did not say: older logs have no playlist. */
  custom: boolean;
  scoreUs: number;
  scoreThem: number;
  /** Everyone in the match at its end. */
  board: BoardRow[];
  /** Everyone who was in the match and left before its end; nobody is in both. */
  leavers: LeaverRow[];
  kills: Kill[];
  score: ScorePoint[];
  /**
   * From the start of the record until the match was decided (or the player left), oldest first; the last point holds
   * until `startSec + durationSec`. Null when the recorder did not count titans.
   */
  titans: TitanPoint[] | null;
  /** Until the evac's record ends. Null when the recorder did not keep the players. */
  roster: Roster | null;
}
