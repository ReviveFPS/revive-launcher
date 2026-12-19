// Development only (REVIVE_FAKE_GAMES=100): many games made from the few really logged, to see how the Stats page's
// strips, tabs and totals look with a long history. Each made-up game is a copy of a real one under a new id and an
// earlier time, so opening it shows that real game's page. Counted back from the newest, which is the newest real
// game as it is, every fifth one is marked as a Revive game.
import type { MatchReport, MatchSummary } from '@revive/stats-core';
import type { StatsGames } from '../shared/api';

const PREFIX = 'fake-';
/** Minutes between made-up games. */
const SPACING_MIN = 40;

function sourceOf(back: number): MatchSummary['source'] {
  return back % 5 === 4 ? 'revive' : 'ea';
}

/** `count` made-up games from `real` (oldest first), the newest ending where the real log ends. */
export function fakeGames(real: MatchSummary[], count: number, log: boolean): StatsGames {
  const last = real.at(-1);
  if (!last) return { ea: [], eaLog: log, revive: [] };
  const newest = Date.parse(last.startedAt);
  const ea: MatchSummary[] = [];
  const revive: MatchSummary[] = [];
  for (let i = 0; i < count; i++) {
    // How many games back from the newest: the real games repeat backwards from there, so the newest real game ends
    // the list.
    const back = count - 1 - i;
    const from = real[real.length - 1 - (back % real.length)] ?? last;
    const source = sourceOf(back);
    const game: MatchSummary = {
      ...from,
      source,
      id: `${PREFIX}${back}|${from.id}`,
      startedAt: new Date(newest - back * SPACING_MIN * 60_000).toISOString(),
    };
    (source === 'revive' ? revive : ea).push(game);
  }
  return { ea, eaLog: log, revive };
}

/** For a made-up game's id: the real game it copies. Null for a real id. */
export function realIdOf(id: string): string | null {
  if (!id.startsWith(PREFIX)) return null;
  const bar = id.indexOf('|');
  return bar > 0 ? id.slice(bar + 1) : null;
}

/** The real game's page, under the made-up game's id and source. */
export function asFake(report: MatchReport | null, id: string): MatchReport | null {
  if (!report) return null;
  return { ...report, id, source: sourceOf(Number(id.slice(PREFIX.length, id.indexOf('|')))) };
}
