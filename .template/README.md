# What comes from the template

This folder, and `.copier-answers.yml` are shared by every app made
from the template. Updates change them, so change them in the template, not here. Everything else is this app's own: no
update touches it.

- `agents.md`, `verify.md`: how agents work and prove a change, whatever the app. The app's `AGENTS.md` and verify skill
  add what is its own.
- `cloudflare.md`: the account, the key and the first release.
- `lint.json`, `tsconfig.json`: the settings that `biome.json` and `tsconfig.json` can extend.

CI is this app's own.

In a clean checkout:

```sh
uvx copier update                               # the newest version
uvx copier update --data visibility=private     # another answer
```

Then read the diff, and run the check and the tests.

Package versions are the app's own, so Renovate or you update them there.

Updates need access to the template, whose repository is private.
