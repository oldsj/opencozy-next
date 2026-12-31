// The click-through places the parent's Today cards after the children's day.
import { createContext, useContext, type ComponentProps } from 'react';
import { TwoColumns as Columns } from '@app/design';
import { PhoneCards } from './cards';

export * from '@app/design';
export const ConnectedHome = createContext(false);
export function TwoColumns({ children, ...props }: ComponentProps<typeof Columns>) {
  const connected = useContext(ConnectedHome);
  return <Columns {...props}>{children}{connected && <PhoneCards today />}</Columns>;
}
