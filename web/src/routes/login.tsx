import { Button, Notice, Panel } from '@app/design';

import { signIn, signInErrorText, type SignInError } from '../signin';

// There is no sign-up: a Google account only signs in an adult the household already has.
export function LoginPage({ ended = false, error, next }: { ended?: boolean; error?: SignInError | undefined; next?: string | undefined }) {
  return (
    <div className="mx-auto grid max-w-sm gap-6">
      <Panel heading="Sign in" description="For adults in the household.">
        <div className="grid gap-4">
          {ended && <Notice tone="info">Your sign-in ended. Sign in again to carry on.</Notice>}
          {error && <Notice tone="error">{signInErrorText(error)}</Notice>}
          <Button variant="primary" fullWidth onClick={() => { signIn(next); }}>
            Sign in with Google
          </Button>
        </div>
      </Panel>
    </div>
  );
}
