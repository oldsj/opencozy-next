import type { ElementType, HTMLAttributes, LiHTMLAttributes, MouseEventHandler, ReactNode } from 'react';

import { ChevronRight } from 'lucide-react';

import { cx } from '../cx';

export interface ListProps extends HTMLAttributes<HTMLUListElement> {
  /** Rows side by side where they fit, for a short band such as the TVs on the wall display. */
  columns?: boolean;
}

/** One quiet surface holding rows divided by hairlines. Never nest cards inside it. */
export function List({ className, columns = false, ...props }: ListProps) {
  return <ul {...props} className={cx('oc-list', columns && 'oc-list--columns', className)} />;
}

export interface ListRowProps extends Omit<LiHTMLAttributes<HTMLLIElement>, 'title'> {
  /** What the row is: a reward, a chore, a person. */
  title: ReactNode;
  /** Heading element for the title, so a row reads as part of its section. */
  titleAs?: ElementType;
  /** One line of supporting facts, usually joined with " · ". */
  meta?: ReactNode;
  /** An avatar or icon that identifies the row at a glance. */
  leading?: ReactNode;
  /** A value, a status tag, or the row's own actions. */
  trailing?: ReactNode;
  /** One named button covering the row. Keep other actions out of its title. */
  action?: { label: string; onClick: MouseEventHandler<HTMLButtonElement>; current?: boolean; disabled?: boolean };
  /** Move the trailing slot under the text when the list is narrow (rows with several actions). */
  stackOnNarrow?: boolean;
  /** Quieter text for archived or inactive rows. */
  muted?: boolean;
}

export function ListRow({
  action,
  children,
  className,
  leading,
  meta,
  muted = false,
  stackOnNarrow = false,
  title,
  titleAs: Title = 'h3',
  trailing,
  ...props
}: ListRowProps) {
  return (
    <li
      {...props}
      className={cx(
        'oc-list-row',
        action && 'oc-list-row--action',
        !leading && 'oc-list-row--no-leading',
        stackOnNarrow && 'oc-list-row--stack',
        muted && 'oc-list-row--muted',
        className,
      )}
    >
      {leading && <div className="oc-list-row__leading">{leading}</div>}
      <div className="oc-list-row__main">
        <Title className="oc-list-row__title">
          {action ? (
            <button type="button" className="oc-list-row__action" aria-label={action.label} aria-current={action.current || undefined} disabled={action.disabled} onClick={action.onClick}>
              {title}
            </button>
          ) : title}
        </Title>
        {meta && <div className="oc-list-row__meta">{meta}</div>}
        {children}
      </div>
      {(trailing || action) && (
        <div className="oc-list-row__trailing">
          {trailing || <ChevronRight aria-hidden="true" size={18} />}
        </div>
      )}
    </li>
  );
}
