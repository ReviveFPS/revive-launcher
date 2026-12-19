import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EAStats } from '../src/main/stats';
import { tempDir } from './helpers';

/** The lines of one small game in the EA log: `name` (EA id `id`) wins 2:1 on a full scoreboard, an hour into `day`. */
function game(day: number, name: string, id: string, finished = true): string {
  const ts = (seconds: number) => new Date(Date.UTC(2026, 11, day, 20, 0, seconds)).toISOString();
  const others = ['b', 'c', 'd', 'e', 'f', 'g', 'h'].map((n, i) => ({
    name: n,
    team: i % 2 ? 2 : 3,
    assault: 1,
  }));
  const lines: object[] = [
    {
      ts: ts(0),
      session: 's',
      event: 'game_start',
      map: 'mp_rise',
      mode: 'aitdm',
      local: name,
      local_id: id,
    },
    { ts: ts(5), session: 's', event: 'game_state', state: 'Playing' },
    {
      ts: ts(20),
      session: 's',
      event: 'kill',
      attacker: name,
      victim: 'b',
      victim_type: 'pilot',
      attacker_type: 'pilot',
      weapon: 'mp_weapon_car',
      local: 'attacker',
    },
  ];
  if (finished) {
    lines.push({
      ts: ts(65),
      session: 's',
      event: 'game_end',
      result: 'win',
      score_us: 2,
      score_them: 1,
      scoreboard: [{ name, id, team: 2, assault: 5, pilot_kills: 1, deaths: 0 }, ...others],
    });
  }
  return lines.map((l) => `${JSON.stringify(l)}\n`).join('');
}

async function setup() {
  const dir = await tempDir('stats');
  const log = path.join(dir, 'r2revive_stats.jsonl');
  const indexFile = path.join(dir, 'data', 'index.json');
  return { log, indexFile, stats: new EAStats({ logFile: () => log, indexFile }) };
}

describe('EA stats from the log', () => {
  it('has nothing without a log', async () => {
    const { stats } = await setup();
    expect(await stats.list(null)).toEqual({ log: false, games: [] });
    expect(await stats.report('ea-x')).toBeNull();
    expect(await new EAStats({ logFile: () => null, indexFile: 'unused' }).list(null)).toEqual({
      log: false,
      games: [],
    });
  });

  it('lists games, unfinished ones as incomplete, and reads what the log gained since', async () => {
    const { log, stats } = await setup();
    await fs.writeFile(log, game(1, 'Ace', '1') + game(2, 'Ace', '1', false));
    const first = await stats.list(null);
    expect(first.log).toBe(true);
    expect(first.games.map((g) => [g.startedAt.slice(0, 10), g.result, g.pilotKills, g.counted])).toEqual([
      ['2026-12-01', 'win', 1, true],
      ['2026-12-02', 'incomplete', 1, false],
    ]);

    // The second game ends (with a half-written line after it) and a third is played.
    const rest = game(2, 'Ace', '1').split('\n').slice(3).join('\n');
    await fs.appendFile(log, rest + game(3, 'Ace', '1') + '{"ts":"2026-12-03T2');
    const second = await stats.list(null);
    expect(second.games.map((g) => [g.startedAt.slice(0, 10), g.result])).toEqual([
      ['2026-12-01', 'win'],
      ['2026-12-02', 'win'],
      ['2026-12-03', 'win'],
    ]);
  });

  it('opens one game from its lines alone, about any player in it', async () => {
    const { log, stats } = await setup();
    await fs.writeFile(log, game(1, 'Ace', '1') + game(2, 'Ace', '1'));
    const { games } = await stats.list(null);
    const report = await stats.report(games[1]!.id);
    expect(report?.startedAt.slice(0, 10)).toBe('2026-12-02');
    expect(report?.events.map((e) => [e.lane, e.who])).toEqual([['frag', 'b']]);
    expect((await stats.report(games[1]!.id, 'b'))?.events.map((e) => e.lane)).toEqual(['death']);
    expect(await stats.report('ea-unknown')).toBeNull();
  });

  it('keeps its index between runs and starts over for another log', async () => {
    const { log, indexFile, stats } = await setup();
    await fs.writeFile(log, game(1, 'Ace', '1'));
    await stats.list(null);
    const saved = JSON.parse(await fs.readFile(indexFile, 'utf8')) as { games: unknown[] };
    expect(saved.games).toHaveLength(1);

    const again = new EAStats({ logFile: () => log, indexFile });
    expect((await again.list(null)).games).toHaveLength(1);

    // A shorter log is a different one.
    await fs.writeFile(log, game(5, 'Ace', '1').slice(0, 200));
    expect((await again.list(null)).games).toEqual([]);
  });

  it('leaves out the match being played while the game is open', async () => {
    const { log, stats } = await setup();
    await fs.writeFile(log, game(1, 'Ace', '1') + game(2, 'Ace', '1', false));
    const days = async (playingSince: number | null) =>
      (await stats.list(null, playingSince)).games.map((g) => [Number(g.startedAt.slice(8, 10)), g.result]);
    // The game opened before the second match started: that match is the one being played.
    expect(await days(Date.UTC(2026, 11, 2, 19))).toEqual([[1, 'win']]);
    // The game was opened after it: the match was left and is over.
    expect(await days(Date.UTC(2026, 11, 2, 21))).toEqual([
      [1, 'win'],
      [2, 'incomplete'],
    ]);
    expect(await days(null)).toEqual([
      [1, 'win'],
      [2, 'incomplete'],
    ]);
    // Back in the lobby: the match was left, and it is over though the game stays open. What follows the lobby line
    // (here, a later launch's lines) is not part of it.
    const lobby = (hour: number) =>
      `${JSON.stringify({ ts: new Date(Date.UTC(2026, 11, 2, hour)).toISOString(), session: 's', event: 'lobby' })}\n`;
    const { log: log2, stats: left } = await setup();
    const kill = game(2, 'Ace', '1', false).split('\n')[2]!.replace('20:00:20', '23:00:00');
    await fs.writeFile(log2, game(1, 'Ace', '1') + game(2, 'Ace', '1', false) + lobby(21) + `${kill}\n`);
    const games = (await left.list(null, Date.UTC(2026, 11, 2, 19))).games;
    expect(games.map((g) => [Number(g.startedAt.slice(8, 10)), g.result, g.durationSec])).toEqual([
      [1, 'win', 60],
      [2, 'incomplete', 15],
    ]);

    // A finished newest match is never left out.
    await fs.appendFile(log, game(2, 'Ace', '1').split('\n').slice(3).join('\n'));
    expect(await days(Date.UTC(2026, 11, 2, 19))).toEqual([
      [1, 'win'],
      [2, 'win'],
    ]);
  });

  it('tells when a game ends or a new one starts, from what the log gained', async () => {
    const { log, stats } = await setup();
    expect(await stats.poll()).toBe(false);
    await fs.writeFile(log, game(1, 'Ace', '1', false));
    // The first look only takes note of the log.
    expect(await stats.poll()).toBe(false);
    expect(await stats.poll()).toBe(false);

    // More of the match: kills and scores, no end yet.
    const kill = game(1, 'Ace', '1', false).split('\n')[2]!;
    await fs.appendFile(log, `${kill}\n`);
    expect(await stats.poll()).toBe(false);

    // The match ends, its end line seen in two pieces, cut inside its event field.
    const end = game(1, 'Ace', '1').split('\n')[3]!;
    const cut = end.indexOf('game_end') + 4;
    await fs.appendFile(log, end.slice(0, cut));
    expect(await stats.poll()).toBe(false);
    await fs.appendFile(log, `${end.slice(cut)}\n`);
    expect(await stats.poll()).toBe(true);
    expect(await stats.poll()).toBe(false);

    // The next match starts, and is left: the player is back in the lobby.
    await fs.appendFile(log, game(2, 'Ace', '1', false));
    expect(await stats.poll()).toBe(true);
    await fs.appendFile(log, '{"ts":"2026-12-02T21:00:00.000Z","session":"s","event":"lobby"}\n');
    expect(await stats.poll()).toBe(true);
    expect(await stats.poll()).toBe(false);

    // A shorter log is another log.
    await fs.writeFile(log, game(3, 'Ace', '1').slice(0, 100));
    expect(await stats.poll()).toBe(true);
  });

  it("shows only the linked EA account's games, under any name it played with", async () => {
    const { log, stats } = await setup();
    await fs.writeFile(log, game(1, 'Ace', '1') + game(2, 'Other', '2') + game(3, 'AceRenamed', '1'));
    const days = async (name: string | null) =>
      (await stats.list(name)).games.map((g) => Number(g.startedAt.slice(8, 10)));
    expect(await days(null)).toEqual([1, 2, 3]);
    expect(await days('ace')).toEqual([1, 3]);
    expect(await days('Other')).toEqual([2]);
    // A name the log has never seen cannot tell the accounts apart.
    expect(await days('Stranger')).toEqual([1, 2, 3]);
  });
});
