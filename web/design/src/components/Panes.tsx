import { createContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { MousePointerClick } from 'lucide-react';

import { EmptyState } from './EmptyState';

// A detail can belong to a row many levels down. Give it one home for both
// native modal and docked presentation, independent of which row opened it.
export const DetailHost = createContext<HTMLDivElement | null | undefined>(undefined);

interface Columns {
  children: ReactNode;
  secondary: ReactNode;
  /** Keep the current row or paragraph in view when folding or unfolding. */
  keepPlace?: boolean;
}

// The phone scrolls one continuous page. In two columns either side can
// scroll independently, so the old scrollTop belongs to the wrong box.
function useReadingPlace(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panes = ref.current;
    if (!enabled || !panes || typeof ResizeObserver === 'undefined') return;
    const split = () => getComputedStyle(panes).display === 'grid';
    let columns = split();
    let place: Element | null = null;
    const remember = (event: Event) => {
      const box = event.target;
      if (!(box instanceof HTMLElement) || columns !== split()) return;
      if (event.type === 'focusin') {
        place = box.closest('li') ?? box;
        return;
      }
      // Ignore the old scroll box resetting to zero during a resize.
      if (columns ? box.parentElement !== panes : box !== panes) return;
      const rect = box.getBoundingClientRect();
      const middle = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (middle && box.contains(middle)) place = middle.closest('li') ?? middle.closest('p, header');
    };
    const observer = new ResizeObserver(() => {
      if (columns === split()) return;
      columns = !columns;
      if (place && panes.contains(place)) place.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    observer.observe(panes);
    panes.addEventListener('scroll', remember, true);
    panes.addEventListener('focusin', remember);
    return () => {
      observer.disconnect();
      panes.removeEventListener('scroll', remember, true);
      panes.removeEventListener('focusin', remember);
    };
  }, [enabled]);
  return ref;
}

/** Two groups, read in order on a phone. An editor can temporarily cover the second. */
export function TwoColumns({ children, secondary, keepPlace = false }: Columns) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const panes = useReadingPlace(keepPlace);
  return (
    <DetailHost.Provider value={host}>
      <div className="oc-panes" ref={panes}>
        <div className="oc-panes__primary">{children}</div>
        {secondary && <div className="oc-panes__secondary">{secondary}</div>}
        <div className="oc-panes__detail" ref={setHost} />
      </div>
    </DetailHost.Provider>
  );
}

/** Keep a list in place while a row opens its detail sheet. */
export function ListDetail({ children, prompt }: { children: ReactNode; prompt: string }) {
  return (
    <TwoColumns secondary={<EmptyState className="oc-panes__prompt" icon={MousePointerClick} title={prompt} />}>
      {children}
    </TwoColumns>
  );
}
