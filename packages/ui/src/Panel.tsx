import type { HTMLAttributes, ReactNode } from 'react';

export interface PanelProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title?: ReactNode;
  actions?: ReactNode;
}

export function Panel({ title, actions, className, children, ...rest }: PanelProps) {
  return (
    <section className={['rv-panel', className].filter(Boolean).join(' ')} {...rest}>
      {(title || actions) && (
        <header className="rv-panel__header">
          {title && <h2 className="rv-panel__title">{title}</h2>}
          {actions && <div className="rv-panel__actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}
