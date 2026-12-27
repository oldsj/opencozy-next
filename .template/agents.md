# Rules for agents, in every app

The app's `AGENTS.md` adds its own, and wins where it says otherwise. This file comes from the
[template](README.md): a rule for every app is changed there.

## Always

- **Small first.** No new package, service or setting unless the feature needs it.
- **Sign-in, notifications, AI features, exporting data and TestFlight are built once for all apps.** Before building one, read
  "What every app shares" in the template's own README, and take what is there.
- **No sign-in code of our own.** A proven service says who somebody is: Cloudflare Access, unless the owner agreed to another.
  The app checks that service's signed token with a maintained library, never a plain header, and its own code only decides
  what that person may do. Passkeys, passwords, sessions, invite codes, device tokens and keys for agents of our own are
  exceptions, and the owner approves each by name first: say why the service can't do it, and what could go wrong. What is
  approved is in `docs/sign-in-exceptions.md` in the template's repository, and nowhere else.
- **Logs hold no names, no addresses and nothing anybody wrote**, not even inside an error message.
- **Bind only to this app's own storage,** and give it a hostname of its own.
  It also has an Access application of its own, whose audience the Worker checks.
- **Data about children, health or money** that leaves the person's device needs a sign-in, and is encrypted before it is
  saved, as is every backup of it. The key never goes in the repository.
- **Only the owner releases.** Don't run `wrangler login` or `wrangler deploy`, and never put a key in the repository.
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
