// The map: the game's own minimap where we have it, every fight in the game as a faint cloud, and the focused
// player's kills and deaths on top with a line to the other player. The cloud and the lines are drawn on a canvas at
// the size shown; the marks are HTML, so they keep their size and can be pointed at.
import type { FocusEvent, MatchReport } from '@revive/stats-core';
import { useEffect, useMemo, useRef, useState } from 'react';
import minimaps from '../../assets/minimaps/minimaps.json';
import { revive } from '../../revive';

/** Placement of a minimap, from the map's `resource/overviews/<map>.txt` (see assets/minimaps/minimaps.json). */
interface Overview {
  posX: number;
  posY: number;
  /** World units per pixel of a picture 1024 pixels wide, whatever the texture's own size. */
  scale: number;
  /** The picture's size; only the ratio matters (lf_meadow is not square). */
  width: number;
  height: number;
}

const placement = minimaps as unknown as Record<string, Overview | undefined>;

/** Pictures already read, so stepping through games shows them at once. */
const pictures = new Map<string, string>();

/**
 * Where a map's minimap goes, and its picture: copied from the player's game files (main/minimaps), so it is read from
 * the main process. `url` is null while it is being read. No minimap at all gives null.
 */
function useMinimap(map: string): { url: string | null; overview: Overview } | null {
  const overview = placement[map];
  const [read, setRead] = useState<{ map: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!overview || pictures.has(map)) return;
    let alive = true;
    const load = () =>
      void revive
        .getMinimap(map)
        .catch(() => null)
        .then((url) => {
          if (url) pictures.set(map, url);
          if (alive) setRead({ map, url });
        });
    load();
    const stop = revive.onMinimap((copied) => {
      if (copied === map) load();
    });
    return () => {
      alive = false;
      stop();
    };
  }, [map, overview]);

  const url = pictures.get(map) ?? null;
  const missing = read?.map === map && read.url === null;
  return useMemo(() => (overview && (url || !missing) ? { url, overview } : null), [overview, url, missing]);
}

/** World units to fractions of the picture (0 to 1 across, 0 to 1 down). */
type Place = (x: number, y: number) => { fx: number; fy: number };

/**
 * Overview placement: pos_x/pos_y is the picture's top-left corner in the world, and the picture spans scale x 1024
 * world units across (checked against logged kills and every map's spawn points, drydock's 512 px texture included).
 */
function overviewPlace(o: Overview): Place {
  const across = o.scale * 1024;
  const down = (across * o.height) / o.width;
  return (x, y) => ({ fx: (x - o.posX) / across, fy: (o.posY - y) / down });
}

/** Without a minimap: everything the game recorded, fitted into the square with a margin. North is up. */
function fittedPlace(report: MatchReport, events: FocusEvent[]): Place | null {
  const xs = report.fights.map((p) => p[0]);
  const ys = report.fights.map((p) => p[1]);
  for (const e of events) {
    for (const p of [e.victim, e.attacker]) {
      if (p) {
        xs.push(p.x);
        ys.push(p.y);
      }
    }
  }
  if (xs.length === 0) return null;
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const size = Math.max(maxX - minX, maxY - minY, 1) / 0.92;
  const ox = (size - (maxX - minX)) / 2;
  const oy = (size - (maxY - minY)) / 2;
  return (x, y) => ({ fx: (x - minX + ox) / size, fy: (maxY - y + oy) / size });
}

export function MatchMap({
  report,
  events,
  hot,
  onHot,
}: {
  report: MatchReport;
  /** The counted events, then the evac's, as the timeline lists them; only kills on pilots and deaths are drawn. */
  events: FocusEvent[];
  hot: number | null;
  onHot: (i: number | null) => void;
}) {
  const art = useMinimap(report.map);
  const place = useMemo(
    () => (art ? overviewPlace(art.overview) : fittedPlace(report, events)),
    [art, report, events],
  );
  const shown = useMemo(
    () => events.map((e, i) => ({ e, i })).filter(({ e }) => e.lane === 'frag' || e.lane === 'death'),
    [events],
  );
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !place || size.w === 0) return;
    const ratio = window.devicePixelRatio || 1;
    c.width = Math.round(size.w * ratio);
    c.height = Math.round(size.h * ratio);
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, size.w, size.h);
    const at = (x: number, y: number) => {
      const p = place(x, y);
      return [p.fx * size.w, p.fy * size.h] as const;
    };
    g.fillStyle = art ? 'rgba(255, 236, 200, 0.07)' : 'rgba(175, 233, 220, 0.05)';
    for (const [x, y] of report.fights) {
      const [px, py] = at(x, y);
      g.beginPath();
      g.arc(px, py, 7, 0, Math.PI * 2);
      g.fill();
    }
    for (const { e, i } of shown) {
      if (!e.victim || !e.attacker) continue;
      const [ax, ay] = at(e.attacker.x, e.attacker.y);
      const [vx, vy] = at(e.victim.x, e.victim.y);
      g.strokeStyle =
        hot === i
          ? 'rgba(226, 236, 238, 0.95)'
          : e.lane === 'death'
            ? 'rgba(242, 107, 58, 0.5)'
            : 'rgba(90, 176, 255, 0.45)';
      g.lineWidth = hot === i ? 2 : 1;
      g.setLineDash(e.evac ? [3, 3] : []);
      g.beginPath();
      g.moveTo(ax, ay);
      g.lineTo(vx, vy);
      g.stroke();
    }
  }, [place, size, report, shown, hot, art]);

  if (!place) return <p className="st-note">This game has no positions.</p>;
  return (
    <div
      ref={box}
      className={`st-map${art ? ' st-map--art' : ''}`}
      style={art ? { aspectRatio: `${art.overview.width} / ${art.overview.height}` } : undefined}
      role="img"
      aria-label="Top-down positions of the player's kills and deaths"
    >
      {art?.url && <img className="st-map__art" src={art.url} alt="" draggable={false} />}
      <canvas ref={canvas} className="st-map__canvas" />
      {shown.map(({ e, i }) => {
        if (!e.victim) return null;
        const p = place(e.victim.x, e.victim.y);
        const cls =
          e.lane === 'death'
            ? 'st-map__mark st-map__mark--death'
            : `st-map__mark ${e.byTitan ? 'st-map__mark--titan' : 'st-map__mark--pilot'}`;
        return (
          <span
            key={i}
            className={`${cls}${e.evac ? ' st-map__mark--evac' : ''}${hot === i ? ' st-map__mark--hot' : ''}`}
            style={{ left: `${p.fx * 100}%`, top: `${p.fy * 100}%` }}
            onMouseEnter={() => onHot(i)}
            onMouseLeave={() => onHot(null)}
          />
        );
      })}
    </div>
  );
}
