import { describe, expect, it } from 'vitest';
import type { MatchReport, MatchSummary } from '@revive/stats-core';
import { asFake, fakeGames, realIdOf } from '../src/main/fakegames';

const real = (id: string, startedAt: string) => ({ id, startedAt, source: 'ea' }) as MatchSummary;

describe('made-up games', () => {
  const list = [real('ea-a', '2026-12-01T20:00:00.000Z'), real('ea-b', '2026-12-02T20:00:00.000Z')];

  it('copies the real games into as many as asked, every fifth a Revive game, the newest last', () => {
    const games = fakeGames(list, 100, true);
    expect(games.ea).toHaveLength(80);
    expect(games.revive).toHaveLength(20);
    const all = [...games.ea, ...games.revive].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    expect(new Set(all.map((g) => g.id)).size).toBe(100);
    expect(all.at(-1)).toMatchObject({ startedAt: '2026-12-02T20:00:00.000Z', source: 'ea' });
    // The newest made-up game is the newest real one.
    expect(realIdOf(all.at(-1)!.id)).toBe('ea-b');
  });

  it('opens the real game a made-up one copies, under its own id and source', () => {
    const id = fakeGames(list, 5, true).revive[0]?.id ?? '';
    expect(realIdOf(id)).toBe('ea-b');
    expect(realIdOf('ea-a')).toBeNull();
    expect(asFake({ id: 'ea-a', source: 'ea' } as MatchReport, id)).toMatchObject({ id, source: 'revive' });
  });

  it('has nothing to copy without real games', () => {
    expect(fakeGames([], 100, false)).toEqual({ ea: [], eaLog: false, revive: [] });
  });
});
