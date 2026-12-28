import { useContext, useLayoutEffect, useId, useRef, type DialogHTMLAttributes, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

import { cx } from '../cx';
import { DetailHost } from './Panes';

export type SheetPlacement = 'adaptive' | 'right' | 'bottom' | 'detail';

export interface SheetProps extends Omit<DialogHTMLAttributes<HTMLDialogElement>, 'open' | 'onClose' | 'title'> {
  open: boolean;
  /** Called on the close button, Escape, or a click on the backdrop. */
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** Actions: the primary one last. */
  footer?: ReactNode;
  /** `detail` docks in a regular-width workspace. Otherwise it opens as a bottom sheet. */
  placement?: SheetPlacement;
  closeLabel?: string;
}

/** A native dialog. A docked detail leaves the list interactive, a modal traps focus. */
export function Sheet(props: SheetProps) {
  const host = useContext(DetailHost);
  if (!props.open) return null;
  const dialog = <SheetDialog {...props} />;
  if (props.placement !== 'detail' || host === undefined) return dialog;
  return host && createPortal(dialog, host);
}

function SheetDialog({ children, className, closeLabel = 'Close', description, footer, onClose, open, placement = 'adaptive', title, ...props }: SheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = `oc-sheet-${useId().replaceAll(':', '')}`;
  const descriptionId = description ? `${titleId}-description` : undefined;

  useLayoutEffect(() => {
    const trigger = document.activeElement;
    const dialog = dialogRef.current;
    return () => {
      const restore = dialog?.contains(document.activeElement);
      if (dialog?.open) dialog.close();
      if (!(trigger instanceof HTMLElement)) return;
      if (restore) trigger.focus({ preventScroll: true });
      // A confirmation may be closing in the same commit, making the row inert
      // until both dialogs have gone. Don't steal focus from a replacement form.
      queueMicrotask(() => {
        if (document.activeElement === document.body && trigger.isConnected) trigger.focus({ preventScroll: true });
      });
    };
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (placement !== 'detail') {
      if (!dialog.open) dialog.showModal();
      return;
    }
    const place = () => {
      const dock = getComputedStyle(dialog).getPropertyValue('--oc-docked').trim() === '1';
      if (dialog.open && dialog.matches(':modal') === !dock) return;
      // A native dialog can only change modality while closed. Keep the same form,
      // including its caret, focus and scroll container, through both transitions.
      const focus = document.activeElement;
      const body = dialog.querySelector('.oc-sheet__body');
      const offset = body?.scrollTop ?? 0;
      const switching = dialog.open;
      // A question over this form has to stay over it: what is shown as modal last lies on top.
      const above = switching && !dock ? [...document.querySelectorAll<HTMLDialogElement>('.oc-sheet:not(.oc-sheet--detail):modal')] : [];
      const offsets = above.map((other) => other.querySelector('.oc-sheet__body')?.scrollTop ?? 0);
      if (switching) dialog.close();
      if (dock) dialog.show();
      else dialog.showModal();
      above.forEach((other, i) => {
        other.close();
        other.showModal();
        other.querySelector('.oc-sheet__body')?.scrollTo({ top: offsets[i] ?? 0 });
      });
      if (focus instanceof HTMLElement && (dialog.contains(focus) || above.some((other) => other.contains(focus)) || (switching && dock))) focus.focus({ preventScroll: true });
      if (body) body.scrollTop = offset;
    };
    place();
    const workspace = dialog.closest('.oc-manage-shell');
    if (!workspace) return;
    const observer = new ResizeObserver(place);
    observer.observe(workspace);
    observer.observe(dialog); // A larger root font can change the layout at the same window width.
    return () => { observer.disconnect(); };
  }, [open, placement]);

  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === event.currentTarget && (placement !== 'detail' || event.currentTarget.matches(':modal'))) onClose();
  }

  return (
    <dialog
      {...props}
      ref={dialogRef}
      className={cx('oc-sheet', `oc-sheet--${placement}`, placement === 'detail' && 'oc-sheet--bottom', className)}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={handleBackdropClick}
      onKeyDown={(event) => {
        props.onKeyDown?.(event);
        if (event.key === 'Escape' && !event.defaultPrevented && placement === 'detail' && !document.querySelector('dialog:modal')) {
          // Otherwise the same keystroke dismisses the discard question just opened.
          event.preventDefault();
          onClose();
        }
      }}
    >
      <div className="oc-sheet__surface">
        <header className="oc-sheet__header">
          <div>
            <h2 className="oc-sheet__title" id={titleId}>
              {title}
            </h2>
            {description && (
              <p className="oc-sheet__description" id={descriptionId}>
                {description}
              </p>
            )}
          </div>
          <button className="oc-sheet__close" type="button" onClick={onClose} aria-label={closeLabel}>
            <X aria-hidden="true" size={24} />
          </button>
        </header>
        <div className="oc-sheet__body">{children}</div>
        {footer && <footer className="oc-sheet__footer">{footer}</footer>}
      </div>
    </dialog>
  );
}
