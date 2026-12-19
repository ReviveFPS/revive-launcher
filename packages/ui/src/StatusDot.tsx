export type Tone = 'ok' | 'busy' | 'warn' | 'error' | 'idle';

export function StatusDot({ tone, label }: { tone: Tone; label?: string }) {
  return <span className={`rv-status-dot rv-status-dot--${tone}`} role="img" aria-label={label ?? tone} />;
}
