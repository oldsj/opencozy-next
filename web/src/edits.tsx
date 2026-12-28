import { flushSync } from 'react-dom';
import { useBlocker } from '@tanstack/react-router';
import { createContext, useContext, useLayoutEffect, useState, type MouseEvent, type ReactNode } from 'react';

import { Button, ConfirmDialog, Sheet, type SheetProps } from '@app/design';

type Decision = (discard: boolean) => void;
type Editor = { close: () => void; changed: Set<symbol> };

// One active detail per workspace. An inline form elsewhere on the page
// survives switching details, but must participate in a route change.
function createGuard(ask: (decision: Decision) => void) {
  let editor: Editor | undefined;
  const page = new Set<symbol>();
  let leaving = false;
  const dirty = () => !leaving && !!(page.size || editor?.changed.size);
  return {
    page,
    dirty,
    ask,
    // Somebody has just agreed to leave. If they stay after all, it asks again.
    go(exit: () => void) {
      leaving = true;
      setTimeout(() => { leaving = false; }, 2000);
      exit();
    },
    register(current: Editor) {
      editor = current;
      return () => { if (editor === current) editor = undefined; };
    },
    leave: () => dirty() && new Promise<boolean>((resolve) => {
      ask((discard) => { resolve(!discard); });
    }),
    replace(next?: () => void) {
      const current = editor;
      const proceed = () => {
        // Even "Add" followed by "Add" must start a fresh form. Finish closing
        // the old one (including focus restoration) before the next opens.
        if (current && next) flushSync(current.close);
        else current?.close();
        next?.();
      };
      if (current?.changed.size) ask((discard) => { if (discard) proceed(); });
      else proceed();
    },
  };
}

const Guard = createContext<ReturnType<typeof createGuard> | null>(null);
const Changes = createContext<Set<symbol> | null>(null);

export function EditProvider({ children }: { children: ReactNode }) {
  const [decision, setDecision] = useState<Decision | null>(null);
  const [guard] = useState(() => createGuard((answer) => { setDecision(() => answer); }));
  useBlocker({ shouldBlockFn: guard.leave, enableBeforeUnload: guard.dirty });

  const answer = (discard: boolean) => {
    setDecision(null);
    decision?.(discard);
  };
  return (
    <Guard.Provider value={guard}>
      {children}
      <ConfirmDialog
        open={!!decision}
        title="Discard changes?"
        description="Your changes aren’t saved yet."
        cancelLabel="Keep editing"
        confirmLabel="Discard changes"
        tone="danger"
        onCancel={() => { answer(false); }}
        onConfirm={() => { answer(true); }}
      />
    </Guard.Provider>
  );
}

/** Wrap actions that open another editor, including Add. */
export function useOpenEditor() {
  const guard = useContext(Guard);
  return (open: () => void) => (event?: MouseEvent<HTMLElement>) => {
    const trigger = event?.currentTarget;
    const start = () => {
      // Safari doesn't focus a button on a pointer press. Give the sheet a return target.
      trigger?.focus({ preventScroll: true });
      open();
    };
    if (guard) guard.replace(start);
    else start();
  };
}

/** Cancel one inline form, or leave the entire page (for example, on sign out). */
export function useDiscard(changed: boolean | 'page', cancel: () => void) {
  const guard = useContext(Guard);
  return () => {
    if (guard && (changed === 'page' ? guard.dirty() : changed)) guard.ask((discard) => { if (discard) cancel(); });
    else cancel();
  };
}

/** Leave the app for the sign-in, which has its own question: no second one about changes. */
export function useExit() {
  const guard = useContext(Guard);
  return (exit: () => void) => {
    if (guard) guard.go(exit);
    else exit();
  };
}

export function useChanged(changed: boolean) {
  const page = useContext(Guard)?.page;
  const changes = useContext(Changes) ?? page;
  useLayoutEffect(() => {
    if (!changes || !changed) return;
    const id = Symbol();
    changes.add(id);
    return () => { changes.delete(id); };
  }, [changes, changed]);
}

/** Compare controlled values, including choices and reordered steps. Undoing edits clears the warning. */
export function useDraft(value: unknown) {
  const [initial] = useState(() => JSON.stringify(value));
  useChanged(initial !== JSON.stringify(value));
}

type EditProps = Omit<SheetProps, 'placement'> & { draft?: unknown; cancelLabel?: string; destructive?: ReactNode; modal?: boolean };

export function EditSheet(props: EditProps) {
  return props.open ? <EditorBody {...props} /> : null;
}

function EditorBody({ children, draft, destructive, footer, modal, cancelLabel = 'Cancel', onClose, ...props }: EditProps) {
  const guard = useContext(Guard);
  const [changed] = useState(() => new Set<symbol>());
  useLayoutEffect(() => guard?.register({ close: onClose, changed }), [guard, onClose, changed]);
  const close = () => {
    if (guard) guard.replace();
    else onClose();
  };
  return (
    <Changes.Provider value={changed}>
      <Sheet
        {...props}
        placement={modal ? 'bottom' : 'detail'}
        onClose={close}
        footer={<><Button onClick={close}>{cancelLabel}</Button>{footer}</>}
      >
        <Draft value={draft} />
        {children}
        {destructive && <div className="mt-4 border-t border-border pt-3">{destructive}</div>}
      </Sheet>
    </Changes.Provider>
  );
}

function Draft({ value }: { value: unknown }) {
  useDraft(value);
  return null;
}
