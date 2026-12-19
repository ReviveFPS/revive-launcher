import { useCallback, useState, type SetStateAction } from 'react';

// What the Stats page was showing, kept while the launcher runs: the page is unmounted when the player opens another
// page, and coming back shows the same tab, game, player and switches instead of starting over.
const kept = new Map<string, unknown>();

/** `useState` whose value outlives the component, under `key`. */
export function useSticky<T>(key: string, initial: T | (() => T)): [T, (next: SetStateAction<T>) => void] {
  const [value, setValue] = useState<T>(() => {
    if (kept.has(key)) return kept.get(key) as T;
    return typeof initial === 'function' ? (initial as () => T)() : initial;
  });
  const set = useCallback(
    (next: SetStateAction<T>) =>
      setValue((prev) => {
        const resolved = typeof next === 'function' ? (next as (prev: T) => T)(prev) : next;
        kept.set(key, resolved);
        return resolved;
      }),
    [key],
  );
  return [value, set];
}

/** Keeps a value under `key` without a state of its own (a scroll position). */
export function keep(key: string, value: unknown): void {
  kept.set(key, value);
}

export function recall<T>(key: string): T | undefined {
  return kept.get(key) as T | undefined;
}
