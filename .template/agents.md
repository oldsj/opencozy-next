# Rules for agents, in every app

The app's `AGENTS.md` adds its own, and wins where it says otherwise. This file comes from the
[template](README.md): a rule for every app is changed there.

## Always

- **Small first.** No new package, service or setting unless the feature needs it. `.npmrc` refuses install scripts and
  packages less than a week old.
- **Logs hold no names, no addresses and nothing anybody wrote**, not even inside an error message.
- **Other apps share its Cloudflare account.** Bind only to this app's own storage, and give it a hostname of its own.
  It also has an Access application of its own, whose audience the Worker checks.
- **Data about children, health or money** that leaves the person's device needs a sign-in, and is encrypted before it is
  saved, as is every backup of it. The key is only in the app's Worker secrets, and the owner keeps a copy.
- **Only the owner releases, on their own computer.** Never put a Cloudflare key for this app on GitHub, on another machine
  or in a cluster, and don't run `wrangler login` or `wrangler deploy`.
- **Ask the owner** before the first release, anything that costs money, and anything that can lose data.

## Tests

Only the essentials, and fast: what guards data, sign-in, security, money or somebody's safety, plus one check that the app
builds and starts. Don't test screens, wording or simple code. After a build, the whole check stays under a minute.
Never drop or weaken a test that guards one of those.

## AI in the app

Plain rules first: use AI only where rules fail, and never for sums, safety limits or permissions. The app must still
work when AI is off or out of credit.

- **Claude API** where quality or writing matters: `claude-haiku-5-5` for simple bulk work, `claude-opus-5-6` for hard
  work. **Cloudflare Clef** (Workers AI) for small, frequent decisions: yes or no, or pick a category. No model on a
  machine at home. Read the current docs for prices and terms.
- One key per app, with a spending limit, in the platform's secret store. Test with made-up data.
- Ask the owner before real money, health or other personal data goes to any AI service, and before creating a key or
  a paid plan.

## Before calling work done

1. The app's own checks, in its `AGENTS.md`. CI runs them on the pull request, so once is enough.
2. Use the change yourself: the app's verify skill, and [what holds for every app](verify.md).
3. Update the doc your change makes wrong, in the same pull request.
