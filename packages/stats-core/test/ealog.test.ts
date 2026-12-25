import { describe, expect, it } from 'vitest';
import {
  buildReport,
  killDistanceM,
  countedGames,
  readEAGame,
  summarize,
  totals,
  winChance,
  type LogLine,
} from '../src/index';

/** A log line `seconds` after the recording started; play starts at 10. */
function at(seconds: number, event: string, fields: LogLine = {}): LogLine {
  return {
    ts: new Date(Date.UTC(2026, 11, 1, 20, 0, seconds)).toISOString(),
    session: 's1',
    event,
    ...fields,
  };
}

const kill = (seconds: number, fields: LogLine) =>
  at(seconds, 'kill', {
    attacker_type: 'pilot',
    victim_type: 'pilot',
    weapon: 'mp_weapon_car',
    local: '',
    ...fields,
  });

const row = (name: string, team: number, fields: LogLine = {}) => ({
  name,
  team,
  assault: 0,
  score: 0,
  pilot_kills: 0,
  deaths: 0,
  titan_kills: 0,
  npc_kills: 0,
  assists: 0,
  ...fields,
});

/** A small Attrition game: Ace (the recording player) and Bo against Cy and Di. */
function game(): LogLine[] {
  return [
    at(0, 'game_start', { map: 'mp_relic02', mode: 'aitdm', local: 'Ace', local_id: '1', team: 2 }),
    at(10, 'game_state', { state: 'Playing' }),
    at(25, 'score', { score_us: 10, score_them: 5 }),
    kill(30, {
      attacker: 'Ace',
      victim: 'Cy',
      local: 'attacker',
      first_hit: 'me',
      attacker_x: 0,
      attacker_y: 0,
      victim_x: 1000,
      victim_y: 0,
    }),
    kill(32, { attacker: 'Ace', victim: 'Di', local: 'attacker', goose: true }),
    kill(40, { attacker: 'Ace', victim: '', victim_type: 'grunt', local: 'attacker' }),
    kill(50, {
      attacker: 'Cy',
      victim: 'Ace',
      local: 'victim',
      first_hit: 'them',
      attacker_x: 0,
      attacker_y: 0,
      victim_x: 2000,
      victim_y: 0,
    }),
    // A titan with its pilot inside: the titan-kill credit, and the pilot's death.
    at(60, 'titan_kill', {
      attacker: 'Ace',
      victim: 'Cy',
      victim_type: 'titan',
      local: 'attacker',
      weapon: 'mp_titanweapon_sniper',
    }),
    kill(60, {
      attacker: 'Ace',
      victim: 'Cy',
      victim_type: 'titan',
      local: 'attacker',
      weapon: 'mp_titanweapon_sniper',
    }),
    // A titan destroyed by its own owner is not a titan lost.
    kill(65, { attacker: 'Ace', victim: 'Ace', victim_type: 'auto_titan', attacker_type: 'pilot' }),
    kill(70, { attacker: 'Di', victim: 'Bo' }),
    at(70, 'score', { score_us: 60, score_them: 35 }),
    at(110, 'game_end', {
      result: 'win',
      score_us: 65,
      score_them: 35,
      scoreboard: [
        row('Ace', 2, { id: '1', assault: 50, pilot_kills: 3, deaths: 1, titan_kills: 1, npc_kills: 1 }),
        row('Bo', 2, { assault: 10, deaths: 1 }),
        row('Cy', 3, { assault: 30, pilot_kills: 1, deaths: 2 }),
        row('Di', 3, { assault: 5, pilot_kills: 1, deaths: 1 }),
      ],
    }),
    // The evac, after the match was decided: shown, counts for nothing.
    at(116, 'game_state', { state: 'Epilogue' }),
    kill(120, { attacker: 'Cy', victim: 'Ace', local: 'victim' }),
    at(180, 'game_state', { state: 'Postmatch' }),
    // On the post-match screen: not even shown.
    kill(185, { attacker: 'Cy', victim: 'Bo' }),
  ];
}

describe('EA log reader', () => {
  it('marks a custom game by its playlist, and leaves logs without one unmarked', () => {
    const on = (playlist: string) => {
      const [start, ...rest] = game();
      const report = buildReport(readEAGame([{ ...start, playlist }, ...rest])!);
      return [report.custom, summarize(report).custom];
    };
    expect(on('private_match')).toEqual([true, true]);
    expect(on('aitdm')).toEqual([false, false]);
    expect(readEAGame(game())?.custom).toBe(false);
  });

  it('reads a finished game, with times from the start of play and the evac kept apart', () => {
    const match = readEAGame(game());
    expect(match).toMatchObject({
      source: 'ea',
      map: 'mp_relic02',
      mode: 'aitdm',
      localName: 'Ace',
      localId: '1',
      localTeam: 2,
      clockKnown: false,
      startSec: 0,
      durationSec: 100,
      evacEndSec: 170,
      result: 'win',
      scoreUs: 65,
      scoreThem: 35,
    });
    expect(match?.kills.map((k) => [k.t, k.evac])).toEqual([
      ...[20, 22, 30, 40, 50, 50, 55, 60].map((t) => [t, false]),
      [110, true],
    ]);
    expect(match?.score).toEqual([
      { t: 15, us: 10, them: 5 },
      { t: 60, us: 60, them: 35 },
      { t: 100, us: 65, them: 35 },
    ]);
  });

  it('gives each game of a session its own id', () => {
    const first = game();
    const second = game().map((line) => ({ ...line, ts: String(line.ts).replace('T20:', 'T21:') }));
    expect(readEAGame(first)?.id).not.toBe(readEAGame(second)?.id);
  });

  it('reads a game the player left as incomplete, its scoreboard from the kills until they left', () => {
    // Left at 70 s: no `game_end`, and nothing after.
    const left = game().filter((l) => Date.parse(String(l.ts)) <= Date.UTC(2026, 11, 1, 20, 1, 10));
    const match = readEAGame(left)!;
    expect(match).toMatchObject({
      localName: 'Ace',
      localTeam: 2,
      result: 'incomplete',
      durationSec: 60,
      scoreUs: 60,
      scoreThem: 35,
    });
    expect(match.score).toEqual([
      { t: 15, us: 10, them: 5 },
      { t: 60, us: 60, them: 35 },
    ]);
    const counts = (name: string) => {
      const r = match.board.find((b) => b.name === name)!;
      return [r.pilotKills, r.deaths, r.titanKills, r.npcKills];
    };
    expect(match.board[0]?.name).toBe('Ace');
    expect(counts('Ace')).toEqual([3, 1, 1, 1]);
    expect(counts('Cy')).toEqual([1, 2, 0, 0]);
    expect(counts('Di')).toEqual([1, 1, 0, 0]);
    expect(counts('Bo')).toEqual([0, 1, 0, 0]);

    const report = buildReport(match);
    expect(report.rows.every((r) => r.net === null)).toBe(true);
    expect(report.flow.at(-1)?.chance).not.toBe(0);
    expect(report.flow.at(-1)?.chance).not.toBe(1);
    const summary = summarize(report);
    expect(summary).toMatchObject({ result: 'incomplete', place: 0, pilotKills: 3, deaths: 1 });

    // In the totals it is a game, with its kills and deaths, but neither won nor lost and without a place.
    const won = {
      ...summarize(buildReport(readEAGame(game())!)),
      id: 'won',
      startedAt: '2026-12-01T19:00:00Z',
    };
    const t = totals([won, summary]);
    expect(t).toMatchObject({
      games: 2,
      wins: 1,
      losses: 0,
      draws: 0,
      incomplete: 1,
      pilotKills: 6,
      top3: 1,
    });
  });

  it('counts nothing from the evac, but reports it apart', () => {
    const report = buildReport(readEAGame(game())!);
    expect(report.rows.find((r) => r.name === 'Ace')?.deaths).toBe(1);
    expect(report.events.filter((e) => e.lane === 'death')).toHaveLength(1);
    expect(report.nemesis).toEqual({ name: 'Cy', count: 1 });
    expect(report.evacEvents.map((e) => [e.t, e.lane, e.who, e.evac])).toEqual([[110, 'death', 'Cy', true]]);
    expect(report.evacEndSec).toBe(170);
  });

  it('places a late join on the match clock where the log carries it', () => {
    // Came in 5 minutes into the match: the first line after play started for this client says clock 300.
    const late = game().map((l) => {
      const s = (Date.parse(String(l.ts)) - Date.UTC(2026, 11, 1, 20, 0, 0)) / 1000;
      return s >= 10 && l.event !== 'game_start' ? { ...l, clock: 290 + s } : l;
    });
    const match = readEAGame(late)!;
    expect(match).toMatchObject({ clockKnown: true, startSec: 300, durationSec: 100, joinedLate: true });
    expect(match.kills[0]?.t).toBe(320);
    expect(match.score.at(-1)?.t).toBe(400);
    expect(match.evacEndSec).toBe(470);
    const report = buildReport(match);
    // Lives are measured from when the player came in, not from the start of the match.
    expect(report.longestLifeSec).toBe(60);
  });

  it('marks a game the player joined part way', () => {
    expect(readEAGame(game())?.joinedLate).toBe(true);
    const fromStart = game();
    fromStart.splice(2, 0, at(10, 'score', { score_us: 0, score_them: 0 }));
    expect(readEAGame(fromStart)?.joinedLate).toBe(false);
  });

  it('has nothing to show for a game that never started, or without the player on the scoreboard', () => {
    expect(readEAGame(game().slice(0, 1))).toBeNull();
    const stranger = game();
    stranger[0] = { ...stranger[0], local: 'Zed', local_id: '9' };
    expect(readEAGame(stranger)).toBeNull();
    expect(readEAGame([])).toBeNull();
  });

  describe('titan time', () => {
    const titans = (seconds: number, us: number, them: number) =>
      at(seconds, 'score', { score_us: 0, score_them: 0, titans_us: us, titans_them: them });
    /** game() with titan counts: one of ours from 10 s, two of ours and one of theirs from 30, three of theirs from 70. */
    const withTitans = (extra: LogLine[] = []) =>
      [
        ...game(),
        titans(20, 1, 0),
        titans(40, 2, 1),
        titans(80, 0, 3),
        // In the evac: never counted.
        titans(130, 6, 6),
        ...extra,
      ].sort((a, b) => String(a.ts).localeCompare(String(b.ts)));

    it('adds up each titan on the map for every second of play, until the match was decided', () => {
      const match = readEAGame(withTitans())!;
      expect(match.titans).toEqual([
        { t: 0, us: 0, them: 0, play: true },
        { t: 10, us: 1, them: 0, play: true },
        { t: 30, us: 2, them: 1, play: true },
        { t: 70, us: 0, them: 3, play: true },
      ]);
      // Ours: 1 for 20 s, 2 for 40 s. Theirs: 1 for 40 s, 3 for the last 30 s.
      expect(buildReport(match).titanSeconds).toEqual({ us: 100, them: 130 });
    });

    it('counts nothing while the match is not in play, as between rounds', () => {
      const lines = withTitans([
        at(50, 'game_state', { state: 'WinnerDetermined' }),
        at(60, 'game_state', { state: 'Playing' }),
      ]);
      expect(buildReport(readEAGame(lines)!).titanSeconds).toEqual({ us: 80, them: 120 });
    });

    it('counts a game the player left until they left', () => {
      const left = withTitans().filter((l) => Date.parse(String(l.ts)) <= Date.UTC(2026, 11, 1, 20, 1, 10));
      const match = readEAGame(left)!;
      expect(match.result).toBe('incomplete');
      // Left at 60 s: ours 1 for 20 s and 2 for 30 s, theirs 1 for 30 s.
      expect(buildReport(match).titanSeconds).toEqual({ us: 80, them: 30 });
    });

    it('has none for a log written before the stats mod counted titans', () => {
      const match = readEAGame(game())!;
      expect(match.titans).toBeNull();
      expect(buildReport(match).titanSeconds).toBeNull();
    });
  });

  describe('joins and leaves', () => {
    const move = (seconds: number, event: 'player_join' | 'player_leave', name: string, team = 0) =>
      at(seconds, event, { name, team });
    /** game() with its roster: the local player still "unconnected" at the start, as real logs often have it. */
    function withRoster(): LogLine[] {
      const lines = game();
      lines[0] = {
        ...lines[0],
        players: [
          { name: 'unconnected', team: 2 },
          { name: 'Bo', team: 2 },
          { name: 'Cy', team: 3 },
          { name: 'Di', team: 3 },
        ],
      };
      return [
        ...lines,
        // Before play: the line-up. The recording player's own join, and Ed, whose team the game gives later.
        move(5, 'player_join', 'Ace', 2),
        move(6, 'player_join', 'Ed'),
        // A player still connecting: never a real one.
        move(20, 'player_join', 'unconnected'),
        move(21, 'player_leave', 'unconnected'),
        at(36, 'assist', { name: 'Ed', team: 3, total: 1 }),
        move(40, 'player_leave', 'Di', 3),
        // Fay's team comes from her titanfall.
        move(41, 'player_join', 'Fay'),
        at(45, 'titanfall', { player: 'Fay', team: 2 }),
        // Gone for a second: the client lost sight of Cy; he never left.
        move(50, 'player_leave', 'Cy', 3),
        move(51, 'player_join', 'Cy', 3),
        // In the evac: shown, marked.
        move(125, 'player_leave', 'Bo', 2),
        // On the post-match screen: not shown.
        move(190, 'player_leave', 'Cy', 3),
      ].sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    }

    it('lists them with the team sizes after each, from the line-up when play starts', () => {
      const report = buildReport(readEAGame(withRoster())!);
      expect(report.roster.map((r) => [r.t, r.kind, r.name, r.side, `${r.us}v${r.them}`, r.evac])).toEqual([
        [0, 'start', 'Ace', 'us', '2v3', false],
        [30, 'left', 'Di', 'them', '2v2', false],
        [31, 'joined', 'Fay', 'us', '3v2', false],
        [115, 'left', 'Bo', 'us', '2v2', true],
      ]);
      // The same whoever is in focus.
      expect(buildReport(readEAGame(withRoster())!, 'Cy').roster).toEqual(report.roster);
    });

    it('keeps who left before the end apart, with what was counted until then', () => {
      const report = buildReport(readEAGame(withRoster())!);
      expect(report.rows.map((r) => r.name)).toEqual(['Ace', 'Cy', 'Bo', 'Di']);
      // Di is on the final scoreboard, so he was back by the end; nobody is listed twice.
      expect(report.leavers.map((r) => r.name)).toEqual(['Ed', 'Fay']);

      const gone = withRoster().map((l) =>
        l.event === 'game_end'
          ? { ...l, scoreboard: (l.scoreboard as LogLine[]).filter((r) => r.name !== 'Di') }
          : l,
      );
      const di = buildReport(readEAGame(gone)!, 'Di');
      expect(di.rows.map((r) => r.name)).toEqual(['Ace', 'Cy', 'Bo']);
      expect(di.leavers.find((r) => r.name === 'Di')).toMatchObject({
        team: 3,
        leftAt: 30,
        pilotKills: 1,
        deaths: 1,
        net: null,
        place: 0,
      });
      // A leaver can be in focus, and their last life ends when they left.
      expect(di.focus).toBe('Di');
      expect(di.longestLifeSec).toBe(22);
      // Leavers do not count as players of a finished game.
      expect(summarize(di).players).toBe(3);
    });

    it('splits a game the player left by who was still in', () => {
      const left = withRoster().filter((l) => Date.parse(String(l.ts)) <= Date.UTC(2026, 11, 1, 20, 1, 10));
      const report = buildReport(readEAGame(left)!);
      expect(report.rows.map((r) => r.name).sort()).toEqual(['Ace', 'Bo', 'Cy', 'Ed', 'Fay']);
      expect(report.leavers.map((r) => [r.name, r.leftAt])).toEqual([['Di', 30]]);
      expect(summarize(report).players).toBe(6);
    });

    it('has none for a log without the players', () => {
      const match = readEAGame(game())!;
      expect(match.roster).toBeNull();
      expect(buildReport(match).roster).toEqual([]);
    });
  });

  it('reads titan damage from the assault score in Titan Brawl and LTS only', () => {
    const titanMode = (mode: string) => {
      const lines = game();
      lines[0] = { ...lines[0], mode };
      return readEAGame(lines)!;
    };
    expect(readEAGame(game())?.board.every((r) => r.titanDamage === null)).toBe(true);
    for (const mode of ['ttdm', 'lts']) {
      const match = titanMode(mode);
      expect(match.board.map((r) => r.titanDamage)).toEqual([50, 10, 30, 5]);
      const report = buildReport(match);
      expect(report.rows.find((r) => r.name === 'Ace')?.titanDamage).toBe(50);
      expect(summarize(report).titanDamage).toBe(50);
      expect(totals([summarize(report)])).toMatchObject({ titanDamage: 50, titanDamageGames: 1 });
    }
  });

  describe('accuracy', () => {
    const summary = (complete: boolean, schema = 3) =>
      at(111, 'accuracy', {
        schema,
        complete,
        weapons: {
          mp_weapon_shotgun: {
            shots: 40,
            shots_hit: 22,
            ranges: {
              short: { shots: 30, shots_hit: 20, head: 3 },
              none: { shots: 10, shots_hit: 2, head: 0 },
            },
            pilot: { hits: 12, head: 3 },
            ai: { hits: 10, head: 0 },
          },
          mp_weapon_car: {
            shots: 300,
            shots_hit: 120,
            pilot: { hits: 70, head: 9 },
            ai: { hits: 45, head: 20 },
            titan: { hits: 4, crit: 1 },
            other: { hits: 1 },
          },
          // Pierce and splash can land more hits than shots: misses never go below 0.
          mp_titanweapon_sniper: {
            shots: 6,
            shots_hit: 7,
            titan: { hits: 5, crit: 2 },
            auto_titan: { hits: 2, crit: 0 },
          },
        },
      });

    it('reads the summary line, most shots first, with misses as a pilot and as a titan', () => {
      const lines = game();
      lines.splice(lines.findIndex((l) => l.event === 'game_end') + 1, 0, summary(true, 6));
      const match = readEAGame(lines)!;
      expect(match.accuracy?.complete).toBe(true);
      expect(match.accuracy?.weapons.map((w) => w.weapon)).toEqual([
        'mp_weapon_car',
        'mp_weapon_shotgun',
        'mp_titanweapon_sniper',
      ]);
      expect(match.accuracy?.weapons[1]).toEqual({
        weapon: 'mp_weapon_shotgun',
        shots: 40,
        shotsHit: 22,
        pilot: { hits: 12, marks: 3 },
        titan: { hits: 0, marks: 0 },
        autoTitan: { hits: 0, marks: 0 },
        ai: { hits: 10, marks: 0 },
        other: 0,
        ranges: {
          short: { shots: 30, shotsHit: 20, heads: 3 },
          medium: { shots: 0, shotsHit: 0, heads: 0 },
          long: { shots: 0, shotsHit: 0, heads: 0 },
          none: { shots: 10, shotsHit: 2, heads: 0 },
        },
      });
      expect(match.accuracy?.weapons[0]?.ranges).toBeNull();

      const report = buildReport(match);
      expect(report.accuracy?.rows.map((r) => [r.name, r.titanWeapon, r.misses])).toEqual([
        ['CAR', false, 180],
        ['EVA-8 Auto', false, 18],
        ['Plasma Railgun', true, 0],
      ]);
      expect(report.accuracy?.rows[0]?.other).toBe(1);
      expect(report.accuracy?.asPilot).toEqual({ shots: 340, shotsHit: 142, misses: 198 });
      expect(report.accuracy?.asTitan).toEqual({ shots: 6, shotsHit: 7, misses: 0 });
      expect(report.accuracy?.hitsMissing).toBe(false);
      expect(report.accuracy?.byRange).toBe(true);

      // Schema 4 and 5 ranges mixed in AI and titans: not shown
      const older = game();
      older.splice(older.findIndex((l) => l.event === 'game_end') + 1, 0, summary(true, 5));
      expect(buildReport(readEAGame(older)!).accuracy?.byRange).toBe(false);
    });

    it('flags projectile weapons in schema 1, which counted none of their hits, and leaves them out of the totals', () => {
      const lines = game();
      lines.splice(lines.findIndex((l) => l.event === 'game_end') + 1, 0, summary(true, 1));
      const report = buildReport(readEAGame(lines)!);
      expect(report.accuracy?.rows.map((r) => [r.name, r.hitsMissing])).toEqual([
        ['CAR', false],
        ['EVA-8 Auto', false],
        ['Plasma Railgun', true],
      ]);
      expect(report.accuracy?.hitsMissing).toBe(true);
      expect(report.accuracy?.asPilot).toEqual({ shots: 340, shotsHit: 142, misses: 198 });
      expect(report.accuracy?.asTitan).toEqual({ shots: 0, shotsHit: 0, misses: 0 });
    });

    it('finds the summary of a game the player left, written on getting back to the lobby', () => {
      const left = game().filter((l) => Date.parse(String(l.ts)) <= Date.UTC(2026, 11, 1, 20, 1, 10));
      const match = readEAGame([
        ...left,
        summary(false),
        at(115, 'lobby'),
        at(120, 'accuracy', { weapons: {} }),
      ])!;
      expect(match.result).toBe('incomplete');
      expect(match.accuracy?.complete).toBe(false);
      expect(match.accuracy?.weapons).toHaveLength(3);
    });

    it("is the recording player's own: none for older logs, nor in a report about another player", () => {
      expect(readEAGame(game())?.accuracy).toBeNull();
      expect(buildReport(readEAGame(game())!).accuracy).toBeNull();
      const lines = [...game(), summary(true)];
      expect(buildReport(readEAGame(lines)!, 'Cy').accuracy).toBeNull();
      expect(buildReport(readEAGame(lines)!, 'Ace').accuracy).not.toBeNull();
    });
  });
});

describe('match report', () => {
  const report = buildReport(readEAGame(game())!);

  it('adds titans lost and the net score to the scoreboard, best score first', () => {
    expect(report.rows.map((r) => [r.name, r.place, r.titansLost, r.net])).toEqual([
      ['Ace', 1, 0, 45],
      ['Cy', 2, 1, 10],
      ['Bo', 3, 0, 5],
      ['Di', 4, 0, 0],
    ]);
  });

  it("lists the player's kills and deaths in lanes", () => {
    expect(report.events.map((e) => [e.t, e.lane, e.who])).toEqual([
      [20, 'frag', 'Cy'],
      [22, 'frag', 'Di'],
      [30, 'ai', 'grunt'],
      [40, 'death', 'Cy'],
      [50, 'titan', 'Cy'],
      [50, 'frag', 'Cy'],
    ]);
    expect(report.events[4]?.byTitan).toBe(true);
    expect(report.events[0]?.weaponName).toBe('CAR');
  });

  it('counts streaks, multi-kills, lives and the other callouts', () => {
    expect(report.streak).toEqual({ best: 2, fives: 0, tens: 0 });
    expect(report.multi).toEqual({ 2: 1 });
    expect(report.lives).toBe(2);
    expect(report.longestLifeSec).toBe(60);
    expect(report.longestKillM).toBeCloseTo(25.4);
    expect(report.target).toEqual({ name: 'Cy', count: 2 });
    expect(report.nemesis).toEqual({ name: 'Cy', count: 1 });
    expect(report.gooseKills).toBe(1);
    expect(report.firstHit).toEqual({ mine: 1, known: 2 });
    expect(report.weapons).toEqual([
      { id: 'mp_weapon_car', name: 'CAR', count: 3, titan: false },
      { id: 'mp_titanweapon_sniper', name: 'Plasma Railgun', count: 2, titan: true },
    ]);
  });

  it('sets every pair of players head to head', () => {
    expect(report.headToHead).toEqual({
      opponents: ['Cy', 'Di'],
      rows: [
        {
          name: 'Ace',
          cells: [
            { kills: 2, deaths: 1 },
            { kills: 1, deaths: 0 },
          ],
        },
        {
          name: 'Bo',
          cells: [
            { kills: 0, deaths: 0 },
            { kills: 0, deaths: 1 },
          ],
        },
      ],
    });
  });

  it('draws a win chance for Attrition that ends on the result', () => {
    expect(report.winChanceModel).not.toBeNull();
    expect(report.flow.at(-1)?.chance).toBe(1);
    expect(report.flow[0]?.chance).toBeGreaterThan(0.5);
    expect(winChance('lts', [{ t: 0, us: 0, them: 0 }], 'win')).toBeNull();
  });

  it('can be about another player, by their name', () => {
    const cy = buildReport(readEAGame(game())!, 'Cy');
    expect(cy.focus).toBe('Cy');
    expect(cy.events.map((e) => [e.lane, e.who])).toEqual([
      ['death', 'Ace'],
      ['frag', 'Ace'],
      ['death', 'Ace'],
    ]);
    expect(cy.headToHead.opponents).toEqual(['Ace', 'Bo']);
    // Who hit first is only known for the recording player's own fights.
    expect(cy.firstHit).toEqual({ mine: 0, known: 0 });
    // Kill distance too: the recorder only has a last known place for players far from it.
    expect(cy.longestKillM).toBe(0);
    expect(report.longestKillM).toBeCloseTo(25.4);
    expect(buildReport(readEAGame(game())!, 'Nobody').focus).toBe('Ace');
  });
});

describe('totals', () => {
  const one = summarize(buildReport(readEAGame(game())!));

  it('summarizes a game for its player', () => {
    expect(one).toMatchObject({
      result: 'win',
      players: 4,
      place: 1,
      score: 50,
      pilotKills: 3,
      deaths: 1,
      titanKills: 1,
      npcKills: 1,
      bestStreak: 2,
      multiKills: 1,
      gooseKills: 1,
      // Four players: taken for a private or test match.
      counted: false,
    });
    expect(countedGames([one])).toEqual([]);
  });

  it('adds games up, oldest first', () => {
    const later = {
      ...one,
      id: 'b',
      startedAt: '2026-12-02T20:00:00.000Z',
      result: 'loss' as const,
      pilotKills: 7,
      map: 'mp_rise',
    };
    const t = totals([later, one]);
    expect(t).toMatchObject({
      games: 2,
      wins: 1,
      losses: 1,
      pilotKills: 10,
      deaths: 2,
      bestOfMatch: 2,
      trendStep: 1,
    });
    expect(t.trend.map((p) => p.pilotKills)).toEqual([3, 7]);
    expect(t.mostPilotKills).toMatchObject({ value: 7, id: 'b' });
    expect(t.byMap.map((m) => m.name).sort()).toEqual(['Relic', 'Rise']);
    expect(t.weapons[0]).toMatchObject({ id: 'mp_weapon_car', count: 6 });
    expect(t.since).toBe(one.startedAt);
  });

  it('groups the trend from the newest game back', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      ...one,
      id: String(i),
      startedAt: `2026-12-${String(i + 1).padStart(2, '0')}T20:00:00.000Z`,
      pilotKills: i,
    }));
    const t = totals(many);
    expect(t.trendStep).toBe(5);
    expect(t.trend.map((p) => p.games)).toEqual([2, 5, 5]);
    expect(t.trend.at(-1)?.pilotKills).toBe(9);
  });
});

describe('kill distance', () => {
  const at = (weapon: string, feet: number) => ({
    weapon,
    attacker: { x: 0, y: 0 },
    victim: { x: feet * 12, y: 0 },
  });

  it('measures a gun kill in meters', () => {
    expect(killDistanceM(at('mp_weapon_car', 100))).toBeCloseTo(30.48);
  });

  it('leaves out melee, stomps and the Sword Core, where a stale position shows worst', () => {
    expect(killDistanceM(at('melee_titan_sword', 338))).toBeNull();
    expect(killDistanceM(at('damagedef_titan_step', 3))).toBeNull();
    expect(killDistanceM(at('mp_titancore_shift_core', 30))).toBeNull();
  });

  it('needs both positions', () => {
    expect(killDistanceM({ weapon: 'mp_weapon_car', attacker: null, victim: { x: 0, y: 0 } })).toBeNull();
  });
});
