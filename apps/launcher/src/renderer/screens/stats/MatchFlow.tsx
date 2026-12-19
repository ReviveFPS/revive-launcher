// The match flow: both teams' score, the win chance under it, then the focused player's kills and deaths in lanes,
// all on one time axis. Recharts draws each pane at the size it is shown, so text and marks keep their size however
// wide the window gets. The evac, after the match was decided, is shaded and labelled; its kills show but never count.
import type { FocusEvent, MatchReport } from '@revive/stats-core';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { clock } from './format';

/** Room on the left for the panes' labels; the same in every pane so their time axes line up. */
const AXIS_WIDTH = 74;
const MARGIN = { top: 6, right: 12, bottom: 0, left: 0 };
const LANES: { lane: FocusEvent['lane']; label: string }[] = [
  { lane: 'frag', label: 'PILOTS' },
  { lane: 'titan', label: 'TITANS' },
  { lane: 'ai', label: 'AI' },
  { lane: 'death', label: 'DEATHS' },
];
const LANE_ROW = Object.fromEntries(LANES.map((l, i) => [l.lane, i])) as Record<FocusEvent['lane'], number>;
const AXIS_TICK = { fill: 'rgba(226, 236, 238, 0.55)', fontSize: 10 };
const GRID = 'rgba(175, 233, 220, 0.1)';

/** One mark in the lanes: the event, its index in the page's list (for the map and the timeline), and where it sits. */
interface Mark {
  x: number;
  y: number;
  i: number;
  e: FocusEvent;
}

const TAG = { frag: 'Pilot kill', titan: 'Titan kill', ai: 'AI kill', death: 'Death' } as const;

function Tip({ title, lines }: { title: string; lines: string[] }) {
  return (
    <div className="st-tip">
      <div className="st-tip__title">{title}</div>
      {lines.map((l) => (
        <div key={l}>{l}</div>
      ))}
    </div>
  );
}

export function MatchFlow({
  report,
  events,
  hot,
  onHot,
}: {
  report: MatchReport;
  /** The counted events, then the evac's, as the timeline lists them. */
  events: FocusEvent[];
  hot: number | null;
  onHot: (i: number | null) => void;
}) {
  const start = report.startSec;
  const end = start + report.durationSec;
  const last = Math.max(end, report.evacEndSec ?? end);
  // Old logs without the match clock count from when the player came in: say so on the axis.
  const sinceJoin = !report.clockKnown && report.joinedLate;
  const label = (t: number) => (sinceJoin ? `+${clock(t)}` : clock(t));
  const span = last - start;
  const step = span > 1200 ? 300 : span > 600 ? 120 : 60;
  const ticks: number[] = [];
  for (let t = Math.ceil(start / step) * step; t <= last; t += step) ticks.push(t);
  const domain: [number, number] = [start, last];
  const hasChance = report.flow.some((p) => p.chance !== null);
  const top = Math.max(650, report.scoreUs, report.scoreThem);

  // Marks that would sit on top of each other in a lane step up or down a little.
  const spacing = span / 110;
  const placed: Record<string, [number, number][]> = {};
  const marks: Mark[] = events.map((e, i) => {
    const lane = (placed[e.lane] ??= []);
    const level =
      [0, -0.26, 0.26].find((l) => !lane.some(([qx, ql]) => Math.abs(e.t - qx) < spacing && ql === l)) ?? 0;
    lane.push([e.t, level]);
    return { x: e.t, y: LANE_ROW[e.lane] + level, i, e };
  });
  const count = (lane: FocusEvent['lane']) => events.filter((e) => e.lane === lane && !e.evac).length;

  const evac = report.evacEndSec !== null && report.evacEndSec > end && (
    <ReferenceArea
      x1={end}
      x2={report.evacEndSec}
      fill="rgba(226, 236, 238, 0.05)"
      stroke="none"
      ifOverflow="hidden"
    />
  );
  const decided = report.result !== 'incomplete' && report.evacEndSec !== null && (
    <ReferenceLine x={end} stroke="rgba(226, 236, 238, 0.45)" strokeDasharray="3 3" />
  );
  const timeAxis = (shown: boolean) => (
    <XAxis
      type="number"
      dataKey={shown ? 'x' : 't'}
      domain={domain}
      ticks={ticks}
      allowDataOverflow
      tickFormatter={label}
      tick={shown ? AXIS_TICK : false}
      tickLine={false}
      axisLine={false}
      height={shown ? 20 : 1}
    />
  );

  return (
    <div
      className="st-flow"
      role="img"
      aria-label="Both teams' score, the win chance and the player's kills and deaths over the match"
    >
      {report.evacEndSec !== null && report.evacEndSec > end && (
        <div
          className="st-flow__evac"
          style={{
            left: `calc(${AXIS_WIDTH}px + (100% - ${AXIS_WIDTH + MARGIN.right}px) * ${(end - start) / span})`,
          }}
        >
          EVAC <span>not counted</span>
        </div>
      )}
      <ResponsiveContainer width="100%" height={150}>
        <LineChart data={report.flow} margin={MARGIN} syncId="st-flow">
          <CartesianGrid stroke={GRID} horizontal={false} />
          {timeAxis(false)}
          <YAxis
            width={AXIS_WIDTH}
            domain={[0, top]}
            ticks={[0, Math.round(top / 2), top]}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            label={{
              value: 'SCORE',
              angle: -90,
              position: 'insideLeft',
              fill: AXIS_TICK.fill,
              fontSize: 10,
              dx: 6,
            }}
          />
          {evac}
          {decided}
          <Tooltip
            cursor={{ stroke: 'rgba(226, 236, 238, 0.35)' }}
            content={({ active, payload }) => {
              const p = active
                ? (payload?.[0]?.payload as MatchReport['flow'][number] | undefined)
                : undefined;
              return p ? (
                <Tip
                  title={label(p.t)}
                  lines={[
                    `Your team ${p.us}`,
                    `Enemy ${p.them}`,
                    ...(p.chance !== null ? [`Win chance ${Math.round(p.chance * 100)}%`] : []),
                  ]}
                />
              ) : null;
            }}
          />
          <Line
            dataKey="them"
            name="Enemy"
            stroke="var(--st-them)"
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
          <Line
            dataKey="us"
            name="Your team"
            stroke="var(--st-us)"
            strokeWidth={2.5}
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
      {hasChance && (
        <ResponsiveContainer width="100%" height={80}>
          <AreaChart data={report.flow} margin={MARGIN} syncId="st-flow">
            <CartesianGrid stroke={GRID} horizontal={false} />
            {timeAxis(false)}
            <YAxis
              width={AXIS_WIDTH}
              domain={[0, 1]}
              ticks={[0, 0.5, 1]}
              tickFormatter={(v: number) => (v === 0.5 ? 'WIN 50%' : `${v * 100}%`)}
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
            />
            <ReferenceLine y={0.5} stroke="rgba(175, 233, 220, 0.22)" strokeDasharray="3 4" />
            {evac}
            {decided}
            <Tooltip cursor={{ stroke: 'rgba(226, 236, 238, 0.35)' }} content={() => null} />
            <Area
              dataKey="chance"
              baseValue={0.5}
              stroke="#9fd0ff"
              strokeWidth={2}
              fill="rgba(90, 176, 255, 0.16)"
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      )}
      <ResponsiveContainer width="100%" height={130}>
        <ScatterChart margin={{ ...MARGIN, top: 10 }}>
          <CartesianGrid stroke={GRID} horizontalValues={[0, 1, 2, 3]} />
          {timeAxis(true)}
          <YAxis
            type="number"
            dataKey="y"
            width={AXIS_WIDTH}
            domain={[-0.5, 3.5]}
            reversed
            ticks={[0, 1, 2, 3]}
            tickFormatter={(v: number) => {
              const l = LANES[v];
              return l ? `${l.label} ${count(l.lane)}` : '';
            }}
            tick={{ ...AXIS_TICK, fill: 'rgba(226, 236, 238, 0.8)' }}
            tickLine={false}
            axisLine={false}
          />
          {evac}
          {decided}
          <Tooltip
            cursor={false}
            content={({ active, payload }) => {
              const m = active ? (payload?.[0]?.payload as Mark | undefined) : undefined;
              if (!m) return null;
              const e = m.e;
              const other = e.lane === 'titan' ? `${e.who}'s titan` : e.who.replaceAll('_', ' ') || 'World';
              return (
                <Tip
                  title={`${label(e.t)} · ${TAG[e.lane]}${e.evac ? ' (evac, not counted)' : ''}`}
                  lines={[
                    `${e.lane === 'death' ? 'By' : 'On'} ${other}`,
                    e.weaponName,
                    ...(e.headshot ? ['Headshot'] : []),
                    ...(e.goose ? ['Goose'] : []),
                  ]}
                />
              );
            }}
          />
          <Scatter
            data={marks}
            isAnimationActive={false}
            shape={(props: { cx?: number; cy?: number; payload?: Mark }) => {
              const { cx = 0, cy = 0, payload } = props;
              if (!payload) return <g />;
              const on = hot === payload.i;
              const cls = `st-fmark${payload.e.evac ? ' st-fmark--evac' : ''}${on ? ' st-fmark--hot' : ''}`;
              const events = { onMouseEnter: () => onHot(payload.i), onMouseLeave: () => onHot(null) };
              return payload.e.lane === 'death' ? (
                <g className={`${cls} st-fmark--death`} {...events}>
                  <circle cx={cx} cy={cy} r={8} fill="transparent" stroke="none" />
                  <path
                    d={`M${cx - 4} ${cy - 4}L${cx + 4} ${cy + 4}M${cx + 4} ${cy - 4}L${cx - 4} ${cy + 4}`}
                  />
                </g>
              ) : (
                <g className={cls} {...events}>
                  <circle cx={cx} cy={cy} r={8} fill="transparent" stroke="none" />
                  <circle
                    className={
                      payload.e.byTitan
                        ? 'st-fmark__dot st-fmark__dot--titan'
                        : 'st-fmark__dot st-fmark__dot--pilot'
                    }
                    cx={cx}
                    cy={cy}
                    r={on ? 6 : 4.5}
                  />
                </g>
              );
            }}
          />
        </ScatterChart>
      </ResponsiveContainer>
    </div>
  );
}
