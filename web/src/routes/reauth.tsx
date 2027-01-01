import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { ConfirmDialog } from '@app/design';

import { errorCode, meQuery } from '../api/client';
import { useExit } from '../edits';
import { signIn } from '../signin';

// The server's limit is 10 minutes; asking a minute early leaves time to fill in the form.
const RECENT_MS = 9 * 60_000;

const recent = (at: string | undefined) => at === undefined || Date.now() - Date.parse(at) <= RECENT_MS;
const needsSignIn = (error: unknown) => errorCode(error) === 'reauthentication_required';

// Pairing a display or a device, and issuing credentials, need a sign-in within the last 10
// minutes. This sends the adult through the sign-in again and back to this page.
export function useReauth() {
  const signedInAt = useQuery(meQuery).data?.signedInAt;
  const [asking, setAsking] = useState(false);
  const [recentAtOpen] = useState(() => recent(signedInAt));
  const exit = useExit();

  /** Runs `open`, or asks for the sign-in first when it is too old: before a form, not after it. */
  const first = (open: () => void) => {
    if (!recent(signedInAt)) setAsking(true);
    else open();
  };

  /** Asks for the sign-in when that is what the server's error wants. */
  const ask = (error: unknown) => {
    if (needsSignIn(error)) setAsking(true);
  };

  const dialog = (
    <ConfirmDialog
      open={asking}
      title="Sign in again first"
      description="This needs a recent sign-in. You’ll come back to this page."
      confirmLabel="Sign in with Google"
      onCancel={() => { setAsking(false); }}
      onConfirm={() => { exit(() => { signIn(window.location.pathname + window.location.search); }); }}
    />
  );

  return { first, ask, dialog, needsSignIn, recentAtOpen };
}
