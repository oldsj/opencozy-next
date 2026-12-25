// @dsCard group="Overlays"
import { ConfirmDialog } from '../../src';

export function Archive() {
  return (
    <ConfirmDialog
      open
      tone="danger"
      title="Archive Tablet time?"
      description="Children won’t see it any more. History keeps every time it was chosen."
      confirmLabel="Archive"
      onConfirm={() => undefined}
      onCancel={() => undefined}
    />
  );
}

/**
 * Before a sensitive change (pairing a device or a display, adding a key) when the last sign-in is
 * more than 10 minutes old: through Google again, then back to this page.
 */
export function SignInAgain() {
  return (
    <ConfirmDialog
      open
      title="Sign in again first"
      description="This needs a recent sign-in. You’ll come back to this page."
      confirmLabel="Sign in with Google"
      onConfirm={() => undefined}
      onCancel={() => undefined}
    />
  );
}
