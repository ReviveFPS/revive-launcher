import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { LauncherState, StatsGames } from '../../shared/api';
import { revive } from '../revive';
import { MatchTab } from './stats/MatchTab';
import { keep, recall, useSticky } from './stats/sticky';
import { TotalsTab, type Span } from './stats/TotalsTab';

type Tab = 'match' | Span;
const TABS: { id: Tab; label: string }[] = [
  { id: 'match', label: 'Match' },
  { id: 10, label: 'Last 10' },
  { id: 100, label: 'Last 100' },
  { id: 1000, label: 'Last 1,000' },
  { id: 'all', label: 'All time' },
];

/**
 * The Stats page: the last game first, arrows to step through the games, and totals over the last 10, 100 and 1,000
 * games and all time. EA and Revive games share the list to step through and nothing else.
 */
export function StatsScreen({ state }: { state: LauncherState }) {
  // Kept while the launcher runs, so opening Party and coming back shows the same tab, game and scroll position. The
  // games shown at once are the last ones read; a fresh read replaces them a moment later.
  const [stats, setStats] = useSticky<StatsGames | null>('stats.games', null);
  const [tab, setTab] = useSticky<Tab>('stats.tab', 'match');
  // The game open in the Match tab; null follows the newest game.
  const [picked, setPicked] = useSticky<string | null>('stats.picked', null);

  // The page scrolls inside the launcher's content area, which every page shares: keep its place for this page.
  useLayoutEffect(() => {
    const area = document.querySelector<HTMLElement>('.content');
    if (!area) return;
    area.scrollTop = recall<number>('stats.scroll') ?? 0;
    const onScroll = () => keep('stats.scroll', area.scrollTop);
    area.addEventListener('scroll', onScroll, { passive: true });
    return () => area.removeEventListener('scroll', onScroll);
  }, []);

  // A match that ended while the game stays open: the launcher says so when it sees it in the log.
  const [changes, setChanges] = useState(0);
  useEffect(() => revive.onStatsChanged(() => setChanges((n) => n + 1)), []);

  // Read the games when the page opens, when the game folder changes, when the game starts or closes (the match being
  // played is left out while it runs) and when a game ends or a new one starts.
  const gameKind = state.game.kind;
  const installDir = state.install?.dir;
  useEffect(() => {
    if (gameKind === 'starting') return;
    let alive = true;
    void revive
      .getStats()
      .catch((): StatsGames => ({ ea: [], eaLog: false, revive: [] }))
      .then((next) => alive && setStats(next));
    return () => {
      alive = false;
    };
  }, [gameKind, installDir, changes, setStats]);

  // One list to step through, both sources, in the order played.
  const games = useMemo(
    () =>
      stats ? [...stats.ea, ...stats.revive].sort((a, b) => a.startedAt.localeCompare(b.startedAt)) : [],
    [stats],
  );
  // Picking the newest game follows the newest, so the next game to end takes its place.
  const newestId = games.at(-1)?.id;
  const pick = useCallback((id: string) => setPicked(id === newestId ? null : id), [newestId, setPicked]);
  const open = useCallback(
    (id: string) => {
      pick(id);
      setTab('match');
    },
    [pick, setTab],
  );

  if (!stats) return <div className="loading">Loading…</div>;

  const current = games.find((g) => g.id === picked)?.id ?? games.at(-1)?.id;

  return (
    <div className="stats">
      <div className="st-tabs" role="tablist" aria-label="Stats">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`st-tab${tab === t.id ? ' st-tab--on' : ''}`}
            onClick={() => {
              setTab(t.id);
              // A new tab starts at its top.
              document.querySelector('.content')?.scrollTo({ top: 0 });
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab !== 'match' ? (
        <TotalsTab ea={stats.ea} revive={stats.revive} span={tab} onOpen={open} />
      ) : current ? (
        <MatchTab games={games} id={current} onPick={pick} />
      ) : (
        <section className="st-panel st-empty">
          <div className="st-empty__title">No games yet</div>
          <div className="st-empty__body">
            {stats.eaLog
              ? 'The log on this PC has no finished game for this EA account yet. Play a full match and it shows up here.'
              : 'Play a full match on EA servers through this launcher and it shows up here, with the scoreboard, your kills and deaths, and the map. Games on Revive servers follow once those servers record stats.'}
          </div>
        </section>
      )}
    </div>
  );
}
