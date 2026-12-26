# Cloudflare setup

Nothing here needs Cloudflare until the first release. Checked against Cloudflare's docs on 2026-12-25, but not yet tried
from start to finish: fix whatever turns out wrong.

## Which account

There are two, each shared by its apps:

- **Home:** private apps, for the owner's own household. Apps are released only from the owner's own computer: no key that
  can release or read them is ever on GitHub, another machine or a cluster.
- **Customers:** anything that strangers or paying customers use. It is released from GitHub, with a key for each app.

**This app belongs to Home.** If it is sold one day, the customers' version runs in Customers with data of its own, and
this one stays where it is. `uvx copier update --data account=customers` changes only the files here: a live app and its
data stay in the account they are in.

[The free plan](https://developers.cloudflare.com/durable-objects/platform/pricing/) runs this app, up to 100,000 requests a
day. [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) is from $5 a month for the whole account,
not for each app.

## Needs the owner

1. **Account**, once. Protect its login with a passkey, keep the recovery
   codes safe, and add no other members. Then Manage Account > Billing > Billable Usage > Create budget alert. The
   [alert](https://developers.cloudflare.com/billing/manage/budget-alerts/) sends an email; it doesn't stop anything.
1. **Domain**, once: Domains > Onboard a domain, then set the nameservers it shows
   [at the registrar](https://developers.cloudflare.com/fundamentals/manage-domains/add-site/). An app's address must be on
   a domain in the same account, and each app gets a hostname of its own.
   Whoever can edit a domain's DNS can point the app's name somewhere else. If a key on another machine can edit it, use
   a different domain, or the app's `workers.dev` address.
1. **Sign-in.** Once for the account: open Zero Trust, pick a team name and the Free plan. It
   [asks for payment details](https://developers.cloudflare.com/cloudflare-one/setup/) but doesn't charge them. Then for
   this app, never shared with another: Access controls > Applications > Create new application > Self-hosted and private.
   Add the app's address and a
   [policy](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)
   that lists who may sign in. Give the agent the team name and the application's
   [AUD tag](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)
   (Edit > Additional settings). Neither is secret.
1. **Paid plan**, only if the free limits are too small and the account doesn't have it yet: add a card under
   [Billing](https://developers.cloudflare.com/billing/get-started/create-billing-profile/) and choose Workers Paid.
1. **A key for the first release.** Manage account > Settings > Access management > Account API tokens > Create token.
   Making a new Worker [needs Admin on all Workers](https://developers.cloudflare.com/workers/authorization/workers/), and
   its address needs Workers Routes write access on that domain. Let it end tomorrow: until then it reaches every app in
   the account.
   Save it in your password manager, with the account ID.
1. **Release it**, once the agent's part below is merged. On your own computer, with the app's own release script.
1. **A narrow key, right after the first release.** An
   [account token](https://developers.cloudflare.com/workers/authorization/) can be limited to named Workers. Editor on
   this app's Worker alone releases new versions and sets its secrets. Put it wherever the first key is, and delete the
   first one at Cloudflare. **Not tried yet:** the docs don't show how to pick one Worker in that dialog. Custom domains
   can't be limited to one Worker yet, so a release that adds or changes the address may need a wide key for a day again.

The key is only in your password manager: never on GitHub, on another machine, in the repository or in a chat.
Don't use `wrangler login`: it can't be limited to one app.

## An agent does the rest

1. In `wrangler.jsonc`, fill in `ACCESS_TEAM` (`https://<team>.cloudflareaccess.com`), `ACCESS_AUD` and `routes`, and
   merge it.
1. Tell the owner that it's ready. They release it.
1. Once it's live, check that the address asks for a sign-in, and that a request without one gets nothing.
