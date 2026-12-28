import { createContext, useState, type ReactNode } from 'react';
import { MousePointerClick } from 'lucide-react';

import { EmptyState } from './EmptyState';

// A detail can belong to a row many levels down. Give it one home for both
// native modal and docked presentation, independent of which row opened it.
export const DetailHost = createContext<HTMLDivElement | null | undefined>(undefined);

interface Columns {
  children: ReactNode;
  secondary: ReactNode;
}

/** Two groups, read in order on a phone. An editor can temporarily cover the second. */
export function TwoColumns({ children, secondary }: Columns) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <DetailHost.Provider value={host}>
      <div className="oc-panes">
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
