import type { LeaverReportRow, MatchReport, MatchSummary, ReportRow } from '@revive/stats-core';
import { mapName } from '@revive/stats-core';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { revive } from '../../revive';
import { MatchFlow } from './MatchFlow';
import { MatchMap } from './MatchMap';
import { useSticky } from './sticky';
import {
  clock,
  dateTime,
  ratio,
  RESULT_LABEL,
  RESULT_LETTER,
  resultClass,
  shortDate,
  signed,
  SOURCE_LABEL,
  thousands,
} from './format';

// The strip of games around the open one holds as many tiles as fit between Older and Newer: a tile is 22 px wide with
// 6 px between, inside 40 px of padding each side (app.css .st-strip). Never fewer than STRIP_MIN.
const STRIP_TILE = 28;
const STRIP_PAD = 80;
const STRIP_MIN = 7;

/**
 * Month labels for the strip: one where each month starts, plus one on the first tile so the strip always says where
 * it is (dropped if a month starts within the next three tiles, where the labels would collide). Always with the
 * year: "Dec 2026".
 */
function monthMarks(strip: MatchSummary[]): { at: number; label: string }[] {
  const label = (d: Date) => d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  const marks: { at: number; label: string }[] = [];
  let last = '';
  strip.forEach((g, at) => {
    const d = new Date(g.startedAt);
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    if (key !== last) marks.push({ at, label: label(d) });
    last = key;
  });
  const second = marks[1];
  if (second && second.at <= 3) marks.shift();
  return marks;
}

/** How many strip tiles fit in the element, kept up to date as the window resizes. */
function useStripFit() {
  // A callback ref, so the measuring follows the strip if the page draws it anew (loading and loaded views).
  const [el, ref] = useState<HTMLDivElement | null>(null);
  const [fit, setFit] = useState(STRIP_MIN);
  useEffect(() => {
    if (!el) return;
    const measure = () =>
      setFit(Math.max(STRIP_MIN, Math.floor((el.clientWidth - STRIP_PAD + 6) / STRIP_TILE)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return [ref, fit] as const;
}

function Board({
  title,
  side,
  rows,
  leavers,
  timeLabel,
  score,
  label,
  result,
  report,
  onFocus,
}: {
  title: string;
  side: 'us' | 'them';
  rows: ReportRow[];
  /** Who left before the end: grey, under everyone who stayed. */
  leavers: LeaverReportRow[];
  timeLabel: (t: number) => string;
  score: number;
  label: string;
  result: MatchReport['result'];
  report: MatchReport;
  onFocus: (name: string) => void;
}) {
  const hasNet = report.rows[0]?.net != null;
  const hasDamage = report.rows[0]?.titanDamage != null;
  const all: { r: ReportRow; left: LeaverReportRow | null }[] = [
    ...rows.map((r) => ({ r, left: null })),
    ...leavers.map((r) => ({ r, left: r })),
  ];
  const rowClass = (name: string, left: boolean) =>
    [
      left && 'st-table__row--left',
      name === report.focus
        ? 'st-table__row--focus'
        : name === report.localName
          ? 'st-table__row--you'
          : undefined,
    ]
      .filter(Boolean)
      .join(' ') || undefined;
  const leftText = (left: LeaverReportRow) =>
    left.leftAt === null ? 'Left before the end' : `Left at ${timeLabel(left.leftAt)}`;
  return (
    <div>
      <div className="st-board__head">
        <span className={`st-board__team st-side--${side}`}>{title}</span>
        <span className="st-board__score">
          {score} <span className={`st-board__result ${resultClass(result)}`}>{label}</span>
        </span>
      </div>
      <table className="st-table">
        <thead>
          <tr>
            <th scope="col" className="st-table__name">
              Pilot
            </th>
            {result !== 'incomplete' && <th scope="col">Score</th>}
            {hasNet && <th scope="col">Net</th>}
            <th scope="col">Kills</th>
            <th scope="col" className="st-table__wide">
              Deaths
            </th>
            <th scope="col" className="st-table__wide">
              Titans
            </th>
            <th scope="col">Lost</th>
            <th scope="col">AI</th>
            <th scope="col">Ast</th>
            {hasDamage && (
              <th scope="col" className="st-table__wide">
                Damage
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {all.map(({ r, left }) => (
            <tr key={r.name} className={rowClass(r.name, left !== null)}>
              <th scope="row" className="st-table__name">
                <button
                  type="button"
                  className="st-player"
                  title={`${left ? `${leftText(left)}. ` : ''}Show ${r.name}'s kills, deaths and weapons`}
                  onClick={() => onFocus(r.name)}
                >
                  {r.name}
                </button>
              </th>
              {result !== 'incomplete' && <td>{left ? '–' : r.score}</td>}
              {hasNet &&
                (r.net === null ? (
                  <td>–</td>
                ) : (
                  <td className={r.net > 0 ? 'st-result--win' : r.net < 0 ? 'st-result--loss' : undefined}>
                    {signed(r.net)}
                  </td>
                ))}
              <td>{r.pilotKills}</td>
              <td>{r.deaths}</td>
              <td>{r.titanKills}</td>
              <td>{r.titansLost}</td>
              <td>{r.npcKills}</td>
              <td>{r.assists}</td>
              {hasDamage && <td>{r.titanDamage === null ? '–' : thousands(r.titanDamage)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** `part` as a whole percent of `whole`, at most 100; '–' without a whole. */
function percent(part: number, whole: number): string {
  return whole > 0 ? `${Math.min(100, Math.round((100 * part) / whole))}%` : '–';
}

/** A count with its share of the weapon's shots, e.g. "12 · 30%"; blank when nothing. */
function share(count: number, shots: number): string {
  return count > 0 ? `${count} · ${percent(count, shots)}` : '·';
}

/**
 * The recording player's accuracy per weapon: shots, how many hit, misses, and hits by kind of target with their
 * headshots or crits. Only in their own report, for games since the stats mod counted shots.
 */
function Accuracy({ report }: { report: MatchReport }) {
  const accuracy = report.accuracy;
  if (!accuracy) return null;
  const totals = [
    { label: 'As a pilot', t: accuracy.asPilot },
    { label: 'As a titan', t: accuracy.asTitan },
  ].filter((x) => x.t.shots > 0 || x.t.shotsHit > 0);
  return (
    <section className="st-panel">
      <h2 className="st-panel__title">Accuracy</h2>
      <p className="st-note">
        Your shots while the match was in play. A shot is one round of ammo: a burst is several, a shotgun
        blast is one, and it hit if any pellet did. A splash weapon&apos;s shot hit if it damaged anything.
        Each kind of target counts once per shot, so the shares can add up to more than the hit rate. Titans
        include auto-titans.
        {!accuracy.complete && ' You left before the end: the counts stop up to a second before you did.'}
        {accuracy.hitsMissing &&
          ' Hits from weapons that fire projectiles (launchers, the Kraber, most titan guns) are not counted yet, so those weapons show shots only and are left out of the totals.'}
      </p>
      {accuracy.rows.length === 0 ? (
        <p className="st-note">No shots in this game.</p>
      ) : (
        <table className="st-table st-table--accuracy">
          <thead>
            <tr>
              <th scope="col" className="st-table__name">
                Weapon
              </th>
              <th scope="col">Shots</th>
              <th scope="col">Hit</th>
              <th scope="col" className="st-table__wide">
                Missed
              </th>
              <th scope="col" className="st-table__wide">
                Pilots
              </th>
              <th scope="col" className="st-table__wide">
                Pilot headshots
              </th>
              <th scope="col" className="st-table__wide">
                AI
              </th>
              <th scope="col" className="st-table__wide">
                AI headshots
              </th>
              <th scope="col" className="st-table__wide">
                Titans
              </th>
              <th scope="col" className="st-table__wide">
                Critical hits
              </th>
              <th scope="col">Other</th>
            </tr>
          </thead>
          <tbody>
            {accuracy.rows.map((r) => {
              const titanHits = r.titan.hits + r.autoTitan.hits;
              const crits = r.titan.marks + r.autoTitan.marks;
              if (r.hitsMissing)
                return (
                  <tr key={r.weapon}>
                    <th scope="row" className="st-table__name" title={r.weapon}>
                      <span className={r.titanWeapon ? 'st-side--titan' : undefined}>{r.name}</span>
                    </th>
                    <td>{thousands(r.shots)}</td>
                    <td colSpan={9} className="st-table__missing">
                      Hits not counted yet
                    </td>
                  </tr>
                );
              return (
                <tr key={r.weapon}>
                  <th scope="row" className="st-table__name" title={r.weapon}>
                    <span className={r.titanWeapon ? 'st-side--titan' : undefined}>{r.name}</span>
                  </th>
                  <td>{thousands(r.shots)}</td>
                  <td title={`${percent(r.shotsHit, r.shots)} of shots hit`}>{thousands(r.shotsHit)}</td>
                  <td>{thousands(r.misses)}</td>
                  <td>{share(r.pilot.hits, r.shots)}</td>
                  <td>
                    {r.pilot.marks > 0 ? `${r.pilot.marks} · ${percent(r.pilot.marks, r.pilot.hits)}` : '·'}
                  </td>
                  <td>{share(r.ai.hits, r.shots)}</td>
                  <td>{r.ai.marks > 0 ? `${r.ai.marks} · ${percent(r.ai.marks, r.ai.hits)}` : '·'}</td>
                  <td
                    title={
                      titanHits > 0
                        ? `Piloted ${r.titan.hits} (${r.titan.marks} critical hits), auto-titans ${r.autoTitan.hits} (${r.autoTitan.marks} critical hits)`
                        : undefined
                    }
                  >
                    {share(titanHits, r.shots)}
                  </td>
                  <td>{crits > 0 ? `${crits} · ${percent(crits, titanHits)}` : '·'}</td>
                  <td>{r.other || '·'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <AccuracyByRange report={report} />
      {totals.length > 0 && (
        <p className="st-note">
          {totals
            .map(
              ({ label, t }) =>
                `${label}: ${thousands(t.shots)} shots, ${percent(t.shotsHit, t.shots)} hit, ${thousands(t.misses)} missed.`,
            )
            .join(' ')}
        </p>
      )}
    </section>
  );
}

const RANGES = [
  { key: 'short', label: 'Short', span: 'Under 15 m' },
  { key: 'medium', label: 'Medium', span: '15 to 40 m' },
  { key: 'long', label: 'Long', span: '40 m+' },
] as const;

/**
 * Each weapon's accuracy at short, medium and long range, one number each (the counts on hover). Shots
 * with no enemy near the crosshair are in no range.
 */
function AccuracyByRange({ report }: { report: MatchReport }) {
  const accuracy = report.accuracy;
  if (!accuracy?.byRange) return null;
  const rows = accuracy.rows
    .filter((r) => r.ranges && !r.hitsMissing)
    .map((r) => {
      const ranged = RANGES.map(({ key }) => r.ranges![key]);
      return {
        r,
        shots: ranged.reduce((n, c) => n + c.shots, 0),
        shotsHit: ranged.reduce((n, c) => n + c.shotsHit, 0),
      };
    })
    .filter((x) => x.shots > 0);
  if (rows.length === 0) return null;
  return (
    <>
      <h3 className="st-label st-label--section">Against pilots, by range</h3>
      <p className="st-note">
        Pilots on foot only. A shot counts when a pilot you can see is near your crosshair: within 20° of
        their edge up close, 10° at medium range and 5° at long range. A hit&apos;s range is its own distance.
        Overall is the three ranges together.
      </p>
      <div className="st-meters">
        {rows.map(({ r, shots, shotsHit }) => (
          <div className="st-meters__card" key={r.weapon}>
            <div className="st-meters__head">
              <span className={`st-meters__weapon${r.titanWeapon ? ' st-side--titan' : ''}`} title={r.weapon}>
                {r.name}
              </span>
              <span
                className="st-meters__overall"
                title={`${thousands(shotsHit)} of ${thousands(shots)} shots hit`}
              >
                {percent(shotsHit, shots)}
                <small>Overall</small>
              </span>
            </div>
            {RANGES.map(({ key, label, span }) => {
              const c = r.ranges![key];
              const heads = c.heads > 0 ? `, ${c.heads} headshot${c.heads === 1 ? '' : 's'}` : '';
              const fill = c.shots === 0 ? 0 : (100 * c.shotsHit) / c.shots;
              return (
                <div
                  className={`st-meters__row st-range--${key}`}
                  key={key}
                  title={
                    c.shots === 0
                      ? `No shots at ${span}`
                      : `${thousands(c.shotsHit)} of ${thousands(c.shots)} shots hit${heads}`
                  }
                >
                  <span className="st-meters__label">
                    {label}
                    <small>{span}</small>
                  </span>
                  <span className="st-meters__bar" style={{ '--fill': `${fill}%` } as CSSProperties} />
                  <span className="st-meters__value">
                    {c.shots === 0 ? (
                      '·'
                    ) : (
                      <>
                        {percent(c.shotsHit, c.shots)}
                        <small> / {thousands(c.shots)}</small>
                      </>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}

/**
 * Titan time, like a time of possession: each team's titan-seconds either side of a bar split by their shares. Always
 * the recording player's view, as the scoreboard. Nothing when the record has no titan counts.
 */
function TitanTime({ report }: { report: MatchReport }) {
  const seconds = report.titanSeconds;
  if (!seconds) return null;
  const total = seconds.us + seconds.them;
  const usShare = total > 0 ? Math.round((100 * seconds.us) / total) : 0;
  // A share too thin for its label shows the bar only.
  const share = (value: number) => (value >= 8 ? `${value}%` : '');
  const counted =
    report.result === 'incomplete'
      ? 'until you left'
      : report.joinedLate
        ? 'from when you joined until the match was decided'
        : 'until the match was decided';
  return (
    <section className="st-panel">
      <h2 className="st-panel__title">Titan time</h2>
      <p className="st-note">
        Total number of seconds all titans are in play for a team {counted}.
        {report.source === 'ea' &&
          ' This PC counts the titans every 5 seconds, so each change can be a few seconds late.'}
      </p>
      <div className="st-possession">
        <div className="st-possession__team">
          <span className="st-possession__name st-side--us">YOUR TEAM</span>
          <span className="st-possession__value">{thousands(seconds.us)}</span>
          <span className="st-possession__unit">titan-seconds</span>
        </div>
        <div
          className="st-possession__track"
          role="img"
          aria-label={
            total > 0
              ? `Titan time: your team ${usShare}%, enemy ${100 - usShare}%`
              : 'No titan reached the map'
          }
        >
          {seconds.us > 0 && (
            <span className="st-possession__fill st-possession__fill--us" style={{ width: `${usShare}%` }}>
              {share(usShare)}
            </span>
          )}
          {seconds.them > 0 && (
            <span className="st-possession__fill st-possession__fill--them">{share(100 - usShare)}</span>
          )}
        </div>
        <div className="st-possession__team st-possession__team--them">
          <span className="st-possession__name st-side--them">ENEMY</span>
          <span className="st-possession__value">{thousands(seconds.them)}</span>
          <span className="st-possession__unit">titan-seconds</span>
        </div>
      </div>
    </section>
  );
}

interface Callout {
  label: string;
  big: string;
  detail: string;
}

/** What stood out, for the focused player. A callout shows only if it happened. */
function callouts(report: MatchReport, own: boolean): Callout[] {
  const list: Callout[] = [];
  if (report.streak.best >= 5) {
    list.push({ label: 'Kill streak', big: String(report.streak.best), detail: 'pilot kills in one life' });
  }
  const names: Record<number, string> = { 2: 'Double kill', 3: 'Triple kill', 4: 'Quad kill' };
  for (const [size, count] of Object.entries(report.multi)) {
    list.push({
      label: names[Number(size)] ?? `${size} kills at once`,
      big: `×${count}`,
      detail: 'each within 4 s of the last',
    });
  }
  if (report.gooseKills > 0) {
    list.push({
      label: 'Goose kills',
      big: String(report.gooseKills),
      detail: 'pilots shot out of the air after ejecting',
    });
  }
  if (report.longestKillM > 0) {
    list.push({
      label: 'Longest kill',
      big: `${Math.round(report.longestKillM)} m`,
      detail: `average ${Math.round(report.averageKillM)} m`,
    });
  }
  list.push({ label: 'Longest life', big: clock(report.longestLifeSec), detail: `of ${report.lives} lives` });
  if (report.target) {
    list.push({ label: 'Favorite target', big: `×${report.target.count}`, detail: report.target.name });
  }
  if (report.nemesis) {
    list.push({
      label: 'Nemesis',
      big: `×${report.nemesis.count}`,
      detail: `${report.nemesis.name} killed ${own ? 'you' : 'them'} most`,
    });
  }
  if (report.firstHit.known > 0) {
    list.push({
      label: 'Shot first',
      big: `${Math.round((100 * report.firstHit.mine) / report.firstHit.known)}%`,
      detail: `of ${report.firstHit.known} fights with a pilot`,
    });
  }
  return list.slice(0, 8);
}

const TAGS = { frag: 'Pilot', titan: 'Titan', ai: 'AI', death: 'Death' } as const;
const ROSTER_TAGS = { start: 'Start', joined: 'Join', left: 'Leave' } as const;

/** A row of the timeline: a kill or death (`i` indexes the events the flow and the map share), or a join or leave. */
type FeedItem =
  | { kind: 'kill'; t: number; evac: boolean; i: number; e: MatchReport['events'][number] }
  | { kind: 'roster'; t: number; evac: boolean; r: MatchReport['roster'][number] };

function Feed({
  report,
  events,
  label,
  hot,
  onHot,
}: {
  report: MatchReport;
  /** The counted events, then the evac's. */
  events: MatchReport['events'];
  label: (t: number) => string;
  hot: number | null;
  onHot: (i: number | null) => void;
}) {
  const self = report.focus === report.localName ? 'You' : report.focus;
  // Joins and leaves go in among the kills by time, before a kill at the same moment; the evac's stay in the evac.
  const items: FeedItem[] = [
    ...events.map((e, i): FeedItem => ({ kind: 'kill', t: e.t, evac: e.evac, i, e })),
    ...report.roster.map((r): FeedItem => ({ kind: 'roster', t: r.t, evac: r.evac, r })),
  ].sort(
    (a, b) =>
      Number(a.evac) - Number(b.evac) ||
      a.t - b.t ||
      Number(b.kind === 'roster') - Number(a.kind === 'roster'),
  );
  const firstEvac = items.findIndex((item) => item.evac);
  const evacClass = (item: FeedItem, at: number) =>
    `${item.evac ? ' st-feed__row--evac' : ''}${at === firstEvac ? ' st-feed__row--evac-first' : ''}`;
  return (
    <ol className="st-feed">
      {items.map((item, at) => {
        const evacLabel = at === firstEvac ? 'Evac · not counted' : undefined;
        if (item.kind === 'roster') {
          const { r } = item;
          // The start row: play starting, or the recording player coming into a match under way.
          const name =
            r.kind !== 'start'
              ? r.name
              : !report.joinedLate
                ? 'Match'
                : r.name === report.focus && r.name === report.localName
                  ? 'You'
                  : r.name;
          const verb = r.kind === 'start' ? (report.joinedLate ? 'joined' : 'started') : r.kind;
          // Colored by the player's side; "Match started" is nobody's.
          const side = r.kind === 'start' && !report.joinedLate ? '' : r.side;
          return (
            <li
              key={`r${at}`}
              className={`st-feed__row st-feed__row--roster${evacClass(item, at)}`}
              data-evac={evacLabel}
            >
              <span className="st-feed__time">{label(r.t)}</span>
              <span className={`st-feed__name${side ? ` st-side--${side}` : ''}`}>{name}</span>
              <span className="st-feed__verb">{verb}</span>
              <span className="st-feed__name--grow" />
              <span className="st-feed__size" title={`Your team ${r.us}, enemy ${r.them}`}>
                <span className="st-side--us">{r.us}</span> v <span className="st-side--them">{r.them}</span>
              </span>
              <span className="st-feed__tag st-feed__tag--roster">{ROSTER_TAGS[r.kind]}</span>
            </li>
          );
        }
        const { e, i } = item;
        const other =
          e.lane === 'titan' ? `${e.who}'s titan` : e.lane === 'ai' ? e.who.replaceAll('_', ' ') : e.who;
        return (
          <li
            key={`k${i}`}
            className={`st-feed__row st-feed__row--${e.lane}${evacClass(item, at)}${hot === i ? ' st-feed__row--hot' : ''}`}
            data-evac={evacLabel}
            onMouseEnter={() => onHot(i)}
            onMouseLeave={() => onHot(null)}
          >
            <span className="st-feed__time">{label(e.t)}</span>
            <span className="st-feed__name">{e.lane === 'death' ? other || 'World' : self}</span>
            <span className="st-feed__weapon">{e.weaponName}</span>
            <span className="st-feed__name st-feed__name--grow">{e.lane === 'death' ? self : other}</span>
            {(e.headshot || e.goose) && (
              <span className="st-feed__extra">{e.headshot ? 'Headshot' : 'Goose'}</span>
            )}
            <span className={`st-feed__tag st-feed__tag--${e.lane}`}>{TAGS[e.lane]}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** The shape of a match page while the first game loads: header, tiles and both scoreboards, so nothing jumps. */
function MatchSkeleton() {
  return (
    <div className="st-match st-skeleton" aria-busy="true" aria-label="Loading the game">
      <div className="st-skeleton__header">
        <span className="st-skeleton__bone st-skeleton__bone--title" />
        <span className="st-skeleton__bone st-skeleton__bone--score" />
      </div>
      <div className="st-tiles">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className="st-skeleton__bone st-skeleton__bone--tile" />
        ))}
      </div>
      <div className="st-boards">
        <span className="st-skeleton__bone st-skeleton__bone--board" />
        <span className="st-skeleton__bone st-skeleton__bone--board" />
      </div>
    </div>
  );
}

export function MatchTab({
  games,
  id,
  onPick,
}: {
  /** Every game the page can open, both sources, oldest first. */
  games: MatchSummary[];
  id: string;
  onPick: (id: string) => void;
}) {
  // The report on screen, with the game and the player it was asked for, so a slow answer never shows the wrong game.
  // Both are kept when the player leaves the page, so coming back shows the same game at once, about the same player.
  const [loaded, setLoaded] = useSticky<{ id: string; report: MatchReport | null } | null>(
    'match.report',
    null,
  );
  const [focus, setFocus] = useSticky<{ id: string; name: string } | null>('match.focus', null);
  const [hot, setHot] = useState<number | null>(null);
  const focusName = focus?.id === id ? focus.name : undefined;
  // A game keeps its id when the log gains more of it (an incomplete game that went on): read it again then.
  const shown = games.find((g) => g.id === id);
  const revision = shown ? `${shown.result}:${shown.durationSec}` : '';

  useEffect(() => {
    let alive = true;
    void revive
      .getMatch(id, focusName)
      .catch(() => null)
      .then((report) => {
        if (!alive) return;
        setLoaded({ id, report });
        setHot(null);
      });
    return () => {
      alive = false;
    };
  }, [id, focusName, revision, setLoaded]);

  const index = games.findIndex((g) => g.id === id);
  const older = games[index - 1];
  const newer = games[index + 1];
  const newest = games.at(-1);

  // Left and right step through the games, as the arrows do.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select')) return;
      if (event.key === 'ArrowLeft' && older) onPick(older.id);
      if (event.key === 'ArrowRight' && newer) onPick(newer.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [older, newer, onPick]);

  const [stripBox, stripGames] = useStripFit();
  const from = Math.max(0, Math.min(index - Math.floor(stripGames / 2), games.length - stripGames));
  const strip = games.slice(from, from + stripGames);
  const months = monthMarks(strip);
  // While the next game loads, the one before stays on screen, dimmed, so the page keeps its height and the scroll bar
  // does not jump; the strip above already shows the new pick. Only the very first game has nothing to hold the place.
  const pending = loaded?.id !== id;
  const report = loaded?.report ?? null;
  // The kills and deaths the flow, the map and the timeline share: the counted ones, then the evac's. `hot` indexes it.
  const allEvents = useMemo(() => (report ? [...report.events, ...report.evacEvents] : []), [report]);

  const nav = (
    <div className="st-nav">
      <button
        type="button"
        className="st-nav__step"
        disabled={!older}
        onClick={() => older && onPick(older.id)}
      >
        <span className="st-nav__label">‹ Older</span>
      </button>
      <div className="st-nav__middle" ref={stripBox}>
        <div className="st-strip">
          {months.map((m) => (
            <span
              key={m.at}
              className="st-strip__month"
              style={{ left: STRIP_PAD / 2 + m.at * STRIP_TILE }}
              aria-hidden="true"
            >
              {m.label}
            </span>
          ))}
          {strip.map((g) => (
            <button
              key={g.id}
              type="button"
              className={`st-strip__mark st-strip__mark--${g.result} st-source--${g.source}${g.id === id ? ' st-strip__mark--on' : ''}`}
              title={`${mapName(g.map)} · ${shortDate(g.startedAt)}${g.custom ? ' · Custom game' : ''}`}
              aria-label={`${mapName(g.map)}, ${shortDate(g.startedAt)}, ${RESULT_LABEL[g.result]}, ${SOURCE_LABEL[g.source]}${g.custom ? ', custom game' : ''}`}
              aria-current={g.id === id ? 'true' : undefined}
              onClick={() => onPick(g.id)}
            >
              <span className="st-strip__letter" aria-hidden="true">
                {RESULT_LETTER[g.result]}
              </span>
              <i className="st-strip__pip" aria-hidden="true" />
            </button>
          ))}
        </div>
        <div className="st-legend">
          <span>
            Game {index + 1} of {games.length}
          </span>
          <span className="st-legend__item">
            <i className="st-swatch st-swatch--win" />
            Win
          </span>
          <span className="st-legend__item">
            <i className="st-swatch st-swatch--loss" />
            Loss
          </span>
          {games.some((g) => g.result === 'incomplete') && (
            <span className="st-legend__item">
              <i className="st-swatch st-swatch--incomplete" />
              Incomplete
            </span>
          )}
          <span className="st-legend__item">
            <i className="st-swatch st-swatch--edge st-source--ea" />
            EA
          </span>
          <span className="st-legend__item">
            <i className="st-swatch st-swatch--edge st-source--revive" />
            Revive
          </span>
        </div>
      </div>
      <button
        type="button"
        className="st-nav__step"
        disabled={!newer}
        onClick={() => newer && onPick(newer.id)}
      >
        <span className="st-nav__label">Newer ›</span>
      </button>
      <button
        type="button"
        className="st-nav__step st-nav__step--jump"
        disabled={!newest || newest.id === id}
        onClick={() => newest && onPick(newest.id)}
        title="Newest game"
        aria-label="Newest game"
      >
        <span className="st-nav__label">»</span>
      </button>
    </div>
  );

  if (!report) {
    return (
      <>
        {nav}
        {pending ? <MatchSkeleton /> : <p className="st-note">This game could not be read from the log.</p>}
      </>
    );
  }

  // The header, the scoreboard and the score lines are always the recording player's view of the match. Only what is
  // about one player (tiles, callouts, marks, map, weapons) follows the focus.
  const leaver = report.leavers.find((r) => r.name === report.focus);
  const me = leaver ?? report.rows.find((r) => r.name === report.focus);
  const mine = report.rows.filter((r) => r.team === report.localTeam);
  const theirs = report.rows.filter((r) => r.team !== report.localTeam);
  const mineLeft = report.leavers.filter((r) => r.team === report.localTeam);
  const theirsLeft = report.leavers.filter((r) => r.team !== report.localTeam);
  const result = report.result;
  const other = result === 'win' ? 'loss' : result === 'loss' ? 'win' : result;
  // Left before the end: the game never wrote its scoreboard, so there are no scores and no places.
  const incomplete = result === 'incomplete';
  const own = report.focus === report.localName;
  const whose = own ? 'your' : `${report.focus}'s`;
  const lowest = report.flow.reduce<MatchReport['flow'][number] | null>(
    (low, p) => (p.chance !== null && (!low || p.chance < (low.chance ?? 1)) ? p : low),
    null,
  );
  const h2hColumns = `104px repeat(${Math.max(1, report.headToHead.opponents.length)}, minmax(0, 1fr))`;
  // Old logs without the match clock count a late join from when the player came in.
  const timeLabel = (t: number) => (!report.clockKnown && report.joinedLate ? `+${clock(t)}` : clock(t));
  const topWeapon = report.weapons[0]?.count ?? 1;
  // Titan Brawl and LTS: the focused player's damage to titans and their place by it among everyone in the match.
  const damagePlace =
    me && me.titanDamage !== null
      ? 1 + report.rows.filter((r) => (r.titanDamage ?? 0) > (me.titanDamage ?? 0)).length
      : 0;
  const tiles = me
    ? [
        ...(incomplete || leaver
          ? []
          : [{ label: 'Score', value: String(me.score), aside: report.modeName }]),
        ...(me.net !== null ? [{ label: 'Net', value: signed(me.net), aside: 'after losses' }] : []),
        {
          label: 'Pilot kills',
          value: String(me.pilotKills),
          aside: `${ratio(me.pilotKills, me.deaths)} K/D`,
        },
        { label: 'Deaths', value: String(me.deaths), aside: `${report.lives} lives` },
        { label: 'Titan kills', value: String(me.titanKills), aside: `${me.titansLost} lost` },
        { label: 'AI kills', value: String(me.npcKills), aside: `${me.assists} assists` },
        ...(me.titanDamage !== null
          ? [
              {
                label: 'Titan damage',
                value: thousands(me.titanDamage),
                aside: `#${damagePlace} of ${report.rows.length} in the match`,
              },
            ]
          : []),
      ]
    : [];

  return (
    <>
      {nav}
      <div className={`st-match${pending ? ' st-match--pending' : ''}`} aria-busy={pending} inert={pending}>
        <header className="st-header">
          <div className="st-header__main">
            <div className="st-header__source">
              <span className={`st-tag st-source--${report.source}`}>{SOURCE_LABEL[report.source]}</span>
              {report.custom && <span className="st-tag st-tag--custom">Custom game</span>}
              <span className="st-note">
                {report.source === 'ea' ? 'EA server · recorded on this PC' : 'Revive server'}
              </span>
            </div>
            <h1 className={`st-header__result ${resultClass(result)}`}>{RESULT_LABEL[result]}</h1>
            <div className="st-header__sub">
              {report.modeName} · {report.mapName}
            </div>
          </div>
          <div className="st-header__side">
            <div className="st-header__score">
              <span className="st-header__team st-side--us">YOUR TEAM</span>
              <span>{report.scoreUs}</span>
              <span className="st-header__colon">:</span>
              <span>{report.scoreThem}</span>
              <span className="st-header__team st-side--them">ENEMY</span>
            </div>
            <div className="st-header__facts">
              <span>{dateTime(report.startedAt)}</span>
              <span>
                {incomplete ? 'Played' : 'Length'} {clock(report.durationSec)}
              </span>
              {report.joinedLate && (
                <span>{report.clockKnown ? `Joined at ${clock(report.startSec)}` : 'Joined late'}</span>
              )}
              {incomplete && <span>Left before the end</span>}
              {me && !leaver && !incomplete && (
                <span>
                  {own ? 'Placed' : `${report.focus} placed`} #{me.place} of {report.rows.length}
                </span>
              )}
            </div>
          </div>
        </header>

        {!own && (
          <div className="st-focus" role="status">
            <span>
              Showing <strong>{report.focus}</strong>. The result and the scoreboard are still yours;
              everything under the scoreboard is theirs.
            </span>
            <button type="button" className="link" onClick={() => setFocus(null)}>
              Back to you
            </button>
          </div>
        )}

        <section className="st-panel">
          <h2 className="st-panel__title">Scoreboard</h2>
          <p className="st-note">
            {incomplete
              ? 'Both teams from the kills recorded until you left. The game writes its scoreboard only at the end, so there are no scores. In your totals the game counts with its kills and deaths, but not as a win or a loss.'
              : 'Both teams as the match was decided.'}
            {report.mode === 'aitdm' &&
              !incomplete &&
              ' Net is score minus 5 per death and 10 per titan lost.'}
            {report.leavers.length > 0 &&
              ` Players in grey left before ${incomplete ? 'you did' : 'the end'}: their numbers are counted from the kills recorded while they were in, so AI kills can be a little low${incomplete ? '' : ', and they have no score'}.`}
            {report.rows[0]?.titanDamage != null && ' Damage is damage dealt to titans.'} Click a pilot to see
            their game.
          </p>
          <div className="st-boards">
            <Board
              title="YOUR TEAM"
              side="us"
              rows={mine}
              leavers={mineLeft}
              timeLabel={timeLabel}
              score={report.scoreUs}
              label={incomplete ? 'when you left' : RESULT_LABEL[result]}
              result={result}
              report={report}
              onFocus={(name) => setFocus({ id, name })}
            />
            <Board
              title="ENEMY"
              side="them"
              rows={theirs}
              leavers={theirsLeft}
              timeLabel={timeLabel}
              score={report.scoreThem}
              label={incomplete ? 'when you left' : RESULT_LABEL[other]}
              result={other}
              report={report}
              onFocus={(name) => setFocus({ id, name })}
            />
          </div>
        </section>

        <TitanTime report={report} />

        <section
          className="st-tiles"
          style={{ gridTemplateColumns: `repeat(${tiles.length || 1}, minmax(0, 1fr))` }}
        >
          {tiles.map((t) => (
            <div key={t.label} className="st-panel st-tile">
              <div className="st-label">{t.label}</div>
              <div className="st-tile__value">{t.value}</div>
              <div className="st-tile__aside">{t.aside}</div>
            </div>
          ))}
        </section>

        <section className="st-panel">
          <h2 className="st-panel__title">Callouts</h2>
          <p className="st-note">What stood out in this game. A callout shows only if it happened.</p>
          <div className="st-callouts">
            {callouts(report, own).map((c) => (
              <div key={c.label} className="st-callout">
                <div className="st-label">{c.label}</div>
                <div className="st-callout__big">{c.big}</div>
                <div className="st-callout__detail">{c.detail}</div>
              </div>
            ))}
          </div>
        </section>

        <section className="st-panel">
          <h2 className="st-panel__title">Match flow</h2>
          <p className="st-note">
            Both teams&apos; score
            {lowest
              ? `, your team's win chance under it (an estimate from the score and the time, not yet tuned; lowest: ${Math.round((lowest.chance ?? 0) * 100)}% at ${timeLabel(lowest.t)}),`
              : ','}{' '}
            then {whose} kills and deaths. Point at a mark for its details.
            {report.joinedLate &&
              (report.clockKnown
                ? ` You joined ${clock(report.startSec)} into the match; the record starts there.`
                : ' You joined late, and this game was recorded before the log had the match clock: times count from when you joined.')}
            {report.evacEndSec !== null &&
              ' The evac after the match was decided is shaded: what happened there shows, but counts for nothing.'}
          </p>
          <MatchFlow report={report} events={allEvents} hot={hot} onHot={setHot} />
          <div className="st-legend st-legend--left">
            <span className="st-legend__item">
              <i className="st-swatch st-swatch--line st-swatch--us" />
              Your team
            </span>
            <span className="st-legend__item">
              <i className="st-swatch st-swatch--line st-swatch--them" />
              Enemy
            </span>
            <span className="st-legend__item">
              <i className="st-swatch st-swatch--dot st-swatch--pilot" />
              Kill as pilot
            </span>
            <span className="st-legend__item">
              <i className="st-swatch st-swatch--dot st-swatch--titan" />
              Kill in titan
            </span>
            <span>× Death</span>
            {report.evacEvents.length > 0 && (
              <span className="st-legend__item">
                <i className="st-swatch st-swatch--evac" />
                Evac, not counted
              </span>
            )}
          </div>
        </section>

        <section className="st-pair st-pair--map">
          <div className="st-panel">
            <h2 className="st-panel__title">Map</h2>
            <p className="st-note">
              {own ? 'Your' : `${report.focus}'s`} kills and deaths. The faint cloud is every fight in this
              game.
            </p>
            <MatchMap report={report} events={allEvents} hot={hot} onHot={setHot} />
            <p className="st-note st-note--after">
              Dot: the pilot killed. Cross: a death. Lines run to the other player; dashed in the evac.
            </p>
          </div>
          <div className="st-panel st-panel--feed">
            <h2 className="st-panel__title">Timeline</h2>
            <p className="st-note">
              Every kill and death in order, and every player joining or leaving with the team sizes after it
              (your team v enemy). Point at a kill to find it on the map.
            </p>
            <Feed report={report} events={allEvents} label={timeLabel} hot={hot} onHot={setHot} />
          </div>
        </section>

        <section className="st-pair">
          <div className="st-panel">
            <h2 className="st-panel__title">Kills by weapon</h2>
            <p className="st-note">Pilots, titans and AI together.</p>
            <div className="st-bars">
              {report.weapons.slice(0, 8).map((w) => (
                <div key={w.id} className="st-bar">
                  <span className="st-bar__name">{w.name}</span>
                  <span className="st-bar__track">
                    <i
                      className={`st-bar__fill ${w.titan ? 'st-fill--titan' : 'st-fill--pilot'}`}
                      style={{ width: `${Math.max(3, Math.round((88 * w.count) / topWeapon))}%` }}
                    />
                    <span className="st-bar__count">{w.count}</span>
                  </span>
                </div>
              ))}
              {report.weapons.length === 0 && <p className="st-note">No kills in this game.</p>}
            </div>
          </div>
          <div className="st-panel">
            <h2 className="st-panel__title">Head to head</h2>
            <p className="st-note">
              {own ? 'Your team' : `${report.focus}'s team`} down the side, their opponents across. Each cell:
              kills on them, then deaths to them.
            </p>
            <div className="st-h2h" role="table" aria-label="Head to head">
              <div
                className="st-h2h__row st-h2h__row--head"
                role="row"
                style={{ gridTemplateColumns: h2hColumns }}
              >
                <span role="columnheader">Pilot</span>
                {report.headToHead.opponents.map((name) => (
                  <span key={name} role="columnheader" title={name}>
                    {name}
                  </span>
                ))}
              </div>
              {report.headToHead.rows.map((row) => (
                <div
                  key={row.name}
                  role="row"
                  className={`st-h2h__row${row.name === report.focus ? ' st-h2h__row--focus' : ''}`}
                  style={{ gridTemplateColumns: h2hColumns }}
                >
                  <span role="rowheader" title={row.name}>
                    {row.name}
                  </span>
                  {row.cells.map((c, i) => (
                    <span
                      key={i}
                      role="cell"
                      className={
                        c.kills > c.deaths
                          ? 'st-result--win'
                          : c.deaths > c.kills
                            ? 'st-result--loss'
                            : 'st-h2h__even'
                      }
                    >
                      {c.kills || c.deaths ? `${c.kills} – ${c.deaths}` : '·'}
                    </span>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </section>

        <Accuracy report={report} />

        <p className="st-note">
          Counts stop when the match is decided; the evac is shown but never counted.
          {report.source === 'ea' && ' EA games are recorded by this PC and are never added to Revive stats.'}
        </p>
      </div>
    </>
  );
}
