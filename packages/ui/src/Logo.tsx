import logoUrl from '../assets/logo_main.png';

/** The Revive wordmark: white with a glow, made for dark backgrounds. */
export function Logo({ height = 40, className }: { height?: number; className?: string }) {
  return (
    <img
      src={logoUrl}
      alt="Revive"
      height={height}
      className={['rv-logo', className].filter(Boolean).join(' ')}
      draggable={false}
    />
  );
}
