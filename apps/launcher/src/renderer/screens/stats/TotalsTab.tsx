import type { Best, MatchSource, MatchSummary } from '@revive/stats-core';
import { countedGames, killDeathRatio, mapName, modeName, totals } from '@revive/stats-core';
import { useMemo } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useSticky } from './sticky';
import { hours, RESULT_LABEL, shortDate, thousands } from './format';

/** The totals tabs: the last so many counted games, or all of them. */
export type Span = 10 | 100 | 1000 | 'all';

/** The most games the totals' record strip shows; the newest are kept. */
const RECORD_MAX = 120;

const SPAN_LABEL: Record<string, string> = {
  10: 'Last 10',
  100: 'Last 100',
  1000: 'Last 1,000',
  all: 'All time',
};

const AXIS_TICK = { fill: 'rgba(226, 236, 238, 0.55)', fontSize: 10 };

/** Pilot kills and deaths, game by game (or averaged over steps of games), oldest on the left. */
function Trend({ points }: { points: { pilotKills: number; deaths: number }[] }) {
  const top = (Math.floor(Math.max(1, ...points.map((p) => Math.max(p.pilotKills, p.deaths))) / 10) + 1) * 10;
  const data = points.map((p, i) => ({ ...p, n: i + 1 }));
  const dot = (fill: string, r: number) => ({ r, fill, stroke: '#0c1524', strokeWidth: 1.5 });
  return (
    <div className="st-flow" role="img" aria-label="Pilot kills and deaths over these games">
      <ResponsiveContainer width="100%" height={190}>
        <LineChart data={data} margin={{ top: 10, right: 16, bottom: 8, left: 0 }}>
          <CartesianGrid stroke="rgba(175, 233, 220, 0.1)" vertical={false} />
          <XAxis dataKey="n" hide />
          <YAxis
            width={40}
            domain={[0, top]}
            ticks={[0, top / 2, top]}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            cursor={{ stroke: 'rgba(226, 236, 238, 0.35)' }}
            content={({ active, payload }) => {
              const p = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
              return p ? (
                <div className="st-tip">
                  <div className="st-tip__title">#{p.n}</div>
                  <div>Pilot kills {Math.round(p.pilotKills * 10) / 10}</div>
                  <div>Deaths {Math.round(p.deaths * 10) / 10}</div>
                </div>
              ) : null;
            }}
          />
          <Line
            dataKey="deaths"
            stroke="var(--st-them)"
            strokeWidth={2}
            dot={dot('var(--st-them)', 3.5)}
            isAnimationActive={false}
          />
          <Line
            dataKey="pilotKills"
            stroke="var(--st-us)"
            strokeWidth={2.5}
            dot={dot('var(--st-pilot)', 4)}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export function TotalsTab({
  ea,
  revive,
  span,
  onOpen,
}: {
  /** Each source's games, oldest first. They are never added together. */
  ea: MatchSummary[];
  revive: MatchSummary[];
  span: Span;
  /** Opens a game in the Match tab. */
  onOpen: (id: string) => void;
}) {
  // Start on the side that has games.
  // The switches stay as they were left, across the totals tabs and when the player comes back to the page.
  const [source, setSource] = useSticky<MatchSource>('totals.source', () =>
    revive.length > 0 ? 'revive' : 'ea',
  );
  const [mode, setMode] = useSticky<string>('totals.mode', 'all');

  const counted = useMemo(() => countedGames(source === 'ea' ? ea : revive), [source, ea, revive]);
  const modes = useMemo(() => [...new Set(counted.map((g) => g.mode))], [counted]);
  const inMode = mode === 'all' || !modes.includes(mode) ? counted : counted.filter((g) => g.mode === mode);
  const games = span === 'all' ? inMode : inMode.slice(-span);
  const t = useMemo(() => totals(games), [games]);

  const switcher = (
    <div className="st-switch">
      <div className="st-label">Totals for</div>
      <div className={`mode-switch mode-switch--${source}`} role="group" aria-label="Which games">
        {(['revive', 'ea'] as const).map((s) => (
          <button
            key={s}
            type="button"
            className={`mode-switch__option${source === s ? ' mode-switch__option--on' : ''}`}
            aria-pressed={source === s}
            onClick={() => setSource(s)}
          >
            {s === 'revive' ? 'Revive' : 'EA'}
          </button>
        ))}
      </div>
    </div>
  );

  const filter = modes.length > 1 && (
    <label className="st-filter">
      <span className="st-label">Mode</span>
      <select value={modes.includes(mode) ? mode : 'all'} onChange={(e) => setMode(e.target.value)}>
        <option value="all">All modes</option>
        {modes.map((m) => (
          <option key={m} value={m}>
            {modeName(m)}
          </option>
        ))}
      </select>
    </label>
  );

  if (games.length === 0) {
    return (
      <>
        <div className="st-totals__top">
          {switcher}
          {filter}
        </div>
        <section className={`st-panel st-empty st-edge--${source}`}>
          <div className="st-empty__title">
            {source === 'revive' ? 'No Revive games yet' : 'No EA games logged yet'}
          </div>
          <div className="st-empty__body">
            {source === 'revive'
              ? 'Revive totals come from the Revive servers and follow your account to any PC. They also carry what EA games cannot: accuracy for every player, distance, hits and damage. They show up here once the Revive servers record stats.'
              : 'EA totals are counted on this PC from the games it recorded. Play a full match on EA servers through this launcher and it shows up here.'}
          </div>
        </section>
      </>
    );
  }

  const logged = `${inMode.length} game${inMode.length === 1 ? '' : 's'} logged on this PC${t.since && span === 'all' ? `, since ${shortDate(t.since)}` : ''}`;
  const heading =
    source === 'ea' && span === 'all' ? 'All logged games' : (SPAN_LABEL[String(span)] ?? 'All time');
  const perGame = (value: number) => `${(value / t.games).toFixed(1)} a game`;
  const tiles = [
    {
      label: 'K/D',
      value: killDeathRatio(t.pilotKills, t.deaths).toFixed(2),
      aside: 'pilot kills per death',
    },
    { label: 'Pilot kills', value: String(t.pilotKills), aside: perGame(t.pilotKills) },
    { label: 'Deaths', value: String(t.deaths), aside: perGame(t.deaths) },
    { label: 'Titan kills', value: String(t.titanKills), aside: `${t.titansLost} titans lost` },
    // Titan Brawl and LTS have no AI; when every game here is one of them, their titan damage takes the AI tile.
    t.titanDamageGames > 0 && t.titanDamageGames === t.games
      ? {
          label: 'Titan damage',
          value: thousands(t.titanDamage),
          aside: `${thousands(t.titanDamage / t.games)} a game`,
        }
      : { label: 'AI kills', value: String(t.npcKills), aside: perGame(t.npcKills) },
    { label: 'Assists', value: String(t.assists), aside: perGame(t.assists) },
  ];
  const standing = [
    { label: 'MVP', big: String(t.bestOfMatch), detail: 'best score of the match' },
    { label: 'Top 3', big: String(t.top3), detail: `of ${t.games} games` },
    { label: 'Goose kills', big: String(t.gooseKills), detail: 'pilots shot after ejecting' },
    { label: 'Streaks of 5+', big: String(t.streaksOf5), detail: `${t.streaksOf10} of them 10+` },
    { label: 'Multi-kills', big: String(t.multiKills), detail: 'doubles and better' },
    { label: 'Time played', big: hours(t.seconds), detail: 'in counted games' },
  ];
  const bests: { label: string; best: Best | null }[] = [
    { label: 'Most pilot kills', best: t.mostPilotKills },
    { label: 'Longest streak', best: t.longestStreak },
    { label: 'Highest score', best: t.highestScore },
  ];
  const topWeapon = t.weapons[0]?.count ?? 1;
  const decided = t.wins + t.losses;

  return (
    <>
      <div className="st-totals__top">
        {switcher}
        {filter}
        <div className="st-note st-totals__source">
          {source === 'ea'
            ? 'EA games, read from the log on this PC. Only games played through this launcher are in it.'
            : 'Revive games, from the Revive servers.'}
        </div>
      </div>

      <section className={`st-panel st-record st-edge--${source}`}>
        <div>
          <div className="st-label">
            {heading} · {t.games} game{t.games === 1 ? '' : 's'}
          </div>
          <div className="st-record__big">
            {t.wins} – {t.losses}
          </div>
          <div className="st-note">
            wins – losses{t.draws > 0 ? ` · ${t.draws} drawn` : ''}
            {t.incomplete > 0 ? ` · ${t.incomplete} incomplete` : ''} ·{' '}
            {decided > 0 ? `${Math.round((100 * t.wins) / decided)}% won` : 'no result yet'}
          </div>
        </div>
        <div className="st-record__games">
          <div className="st-strip st-strip--wrap">
            {games.slice(-RECORD_MAX).map((g) => (
              <button
                key={g.id}
                type="button"
                className={`st-strip__mark st-strip__mark--${g.result} st-source--${g.source}`}
                title={`${mapName(g.map)} · ${shortDate(g.startedAt)}`}
                aria-label={`Open ${mapName(g.map)}, ${shortDate(g.startedAt)}, ${RESULT_LABEL[g.result]}`}
                onClick={() => onOpen(g.id)}
              >
                <i className="st-strip__pip" aria-hidden="true" />
              </button>
            ))}
          </div>
          <div className="st-legend st-legend--left">
            <span>
              {games.length > RECORD_MAX
                ? `The newest ${RECORD_MAX} of these ${thousands(games.length)} games, oldest on the left.`
                : 'Every game in this total, oldest on the left.'}{' '}
              Click one to open it.
            </span>
            <span className="st-legend__item">
              <i className="st-swatch st-swatch--win" />
              Win
            </span>
            <span className="st-legend__item">
              <i className="st-swatch st-swatch--loss" />
              Loss
            </span>
          </div>
        </div>
      </section>

      <section className="st-tiles">
        {tiles.map((tile) => (
          <div key={tile.label} className="st-panel st-tile">
            <div className="st-label">{tile.label}</div>
            <div className="st-tile__value">{tile.value}</div>
            <div className="st-tile__aside">{tile.aside}</div>
          </div>
        ))}
      </section>

      <section className="st-panel">
        <h2 className="st-panel__title">Standing and callouts</h2>
        <p className="st-note">Added up over these games.</p>
        <div className="st-callouts st-callouts--six">
          {standing.map((c) => (
            <div key={c.label} className="st-callout">
              <div className="st-label">{c.label}</div>
              <div className="st-callout__big">{c.big}</div>
              <div className="st-callout__detail">{c.detail}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="st-panel">
        <h2 className="st-panel__title">{t.trendStep === 1 ? 'Game by game' : 'Trend'}</h2>
        <p className="st-note">
          Pilot kills and deaths{' '}
          {t.trendStep === 1 ? 'in each game' : `per game, averaged over every ${t.trendStep} games`}, oldest
          on the left.
        </p>
        <Trend points={t.trend} />
        <div className="st-legend st-legend--left">
          <span className="st-legend__item">
            <i className="st-swatch st-swatch--line st-swatch--us" />
            Pilot kills
          </span>
          <span className="st-legend__item">
            <i className="st-swatch st-swatch--line st-swatch--them" />
            Deaths
          </span>
        </div>
      </section>

      <section className="st-trio">
        <div className="st-panel">
          <h2 className="st-panel__title">By map</h2>
          <p className="st-note">Most played first.</p>
          <table className="st-table st-table--plain">
            <thead>
              <tr>
                <th scope="col" className="st-table__name">
                  Map
                </th>
                <th scope="col">Games</th>
                <th scope="col">W – L</th>
                <th scope="col">K/D</th>
              </tr>
            </thead>
            <tbody>
              {t.byMap.slice(0, 8).map((m) => (
                <tr key={m.id}>
                  <th scope="row" className="st-table__name">
                    {m.name}
                  </th>
                  <td>{m.games}</td>
                  <td>
                    {m.wins} – {m.losses}
                  </td>
                  <td>{killDeathRatio(m.pilotKills, m.deaths).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="st-panel">
          <h2 className="st-panel__title">Best games</h2>
          <p className="st-note">Records inside these games. Click one to open it.</p>
          <div className="st-bests">
            {bests.map(
              ({ label, best }) =>
                best && (
                  <button key={label} type="button" className="st-best" onClick={() => onOpen(best.id)}>
                    <span className="st-best__big">{best.value}</span>
                    <span>
                      <span className="st-label">{label}</span>
                      <span className="st-best__detail">
                        {mapName(best.map)} · {shortDate(best.startedAt)}
                      </span>
                    </span>
                  </button>
                ),
            )}
          </div>
        </div>
        <div className="st-panel">
          <h2 className="st-panel__title">Kills by weapon</h2>
          <p className="st-note">Pilots, titans and AI together.</p>
          <div className="st-bars st-bars--narrow">
            {t.weapons.slice(0, 8).map((w) => (
              <div key={w.id} className="st-bar">
                <span className="st-bar__name">{w.name}</span>
                <span className="st-bar__track">
                  <i
                    className={`st-bar__fill ${w.titan ? 'st-fill--titan' : 'st-fill--pilot'}`}
                    style={{ width: `${Math.max(3, Math.round((80 * w.count) / topWeapon))}%` }}
                  />
                  <span className="st-bar__count">{w.count}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <p className="st-note">
        {source === 'ea'
          ? `${logged}. EA totals are counted on this PC from the games it recorded and are never added to Revive totals. Games with fewer than 8 players are listed in the Match tab but not counted. Incomplete games (left before the end) count as games, kills and deaths, but not as a win or a loss.`
          : 'Revive totals are never added to EA totals.'}
      </p>
    </>
  );
}
