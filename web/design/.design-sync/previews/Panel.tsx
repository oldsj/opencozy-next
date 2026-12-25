// @dsCard group="Layout"
import { Button, Notice, Panel } from '../../src';

import { signInErrorText } from './fixtures-account';

export function Default() {
  return (
    <Panel heading="Today’s responsibilities" description="Choose a person to see what is waiting.">
      <p>Three chores are ready for the family.</p>
    </Panel>
  );
}

export function Tones() {
  return (
    <div className="grid gap-4">
      <Panel tone="positive" heading="Chore confirmed" description="Ezra put away the board games.">
        <p>10 points added to Ezra’s balance.</p>
      </Panel>
      <Panel tone="attention" heading="Close to a reward" description="Abby is 8 points from Movie night." />
      <Panel tone="error" heading="Couldn’t save the chore" description="Check the connection and try again." />
      <Panel tone="info" heading="Meals are coming later" description="Meal planning isn’t ready yet." />
    </div>
  );
}

/** The sign-in page (/login): Google says who it is. There is no sign-up: adults are added. */
function SignIn({ ended = false, error }: { ended?: boolean; error?: keyof typeof signInErrorText }) {
  return (
    <div className="mx-auto grid max-w-sm gap-6">
      <Panel heading="Sign in" description="For adults in the household.">
        <div className="grid gap-4">
          {ended && <Notice tone="info">Your sign-in ended. Sign in again to carry on.</Notice>}
          {error && <Notice tone="error">{signInErrorText[error]}</Notice>}
          <Button variant="primary" fullWidth>
            Sign in with Google
          </Button>
        </div>
      </Panel>
    </div>
  );
}

export function SignInPage() {
  return <SignIn />;
}

/** Back from Google with an account no adult here uses: nobody is created. */
export function SignInNoAdult() {
  return <SignIn error="no_adult" />;
}

export function SignInEnded() {
  return <SignIn ended />;
}
