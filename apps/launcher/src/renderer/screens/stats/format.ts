import type { MatchResult, MatchSource } from '@revive/stats-core';

/** 754 -> "12:34". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "Dec 5, 2026 · 11:15 PM", in the PC's own time zone. */
export function dateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const day = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${day} · ${time}`;
}

/** "Dec 5". */
export function shortDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

/** 91341 -> "91,341". */
export function thousands(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

export function ratio(kills: number, deaths: number): string {
  return (kills / Math.max(deaths, 1)).toFixed(2);
}

/** "3h 07m". */
export function hours(seconds: number): string {
  return `${Math.floor(seconds / 3600)}h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}m`;
}

export const RESULT_LABEL: Record<MatchResult, string> = {
  win: 'Victory',
  loss: 'Defeat',
  draw: 'Draw',
  incomplete: 'Incomplete',
};
export const RESULT_LETTER: Record<MatchResult, string> = { win: 'W', loss: 'L', draw: 'D', incomplete: '–' };
export const SOURCE_LABEL: Record<MatchSource, string> = { ea: 'EA', revive: 'Revive' };

/** The class that colors something by a result (app.css). */
export function resultClass(result: MatchResult): string {
  return `st-result--${result}`;
}
