# When the agent joins the build

These edits belong to the repository owner of the surrounding files. Line
numbers refer to the branch before integration.

- `Makefile`, before line 194, add the target below. It runs on a Unix host
  with Rust and needs no server, camera, browser, Node or account.
- `Makefile`, line 159, add `-L house-agent/Cargo.lock` to the existing
  scanner command. In `.github/workflows/ci.yml`, line 64, include
  `^house-agent/Cargo\.lock$` in the `locks` filter so that scan runs.
- `.github/workflows/house-agent.yml`, new file from line 1, follow
  `.github/workflows/cloud.yml` lines 7–33 for a read-only checkout on
  `ubuntu-latest`. On pull requests and pushes to main watch `house-agent/**`,
  `api/openapi.yaml`, `Makefile` and the workflow itself. Install the pinned
  toolchain from `house-agent/` with `rustup toolchain install --no-self-update`,
  then run `make house-agent` from the root. The tests own loopback ports
  7221–7224 for the duration of the job. No publish or release step.
- `AGENTS.md`, after line 27, list `house-agent/` as a separate Rust workspace
  for local screens. After line 62 point to its README, the loopback limit,
  the limits on door and alarm orders, and the use of made-up data. After line 122 list
  `make house-agent`. The loopback tests are its start check.

```make
.PHONY: house-agent
house-agent: ## Check the local house agent
	cd house-agent && cargo fmt --all --check
	cd house-agent && cargo clippy --locked --workspace --all-targets -- -D warnings
	cd house-agent && cargo test --locked --workspace
```

## Joining the examples

The agent reads its paths from `example.json`. For a joint run, choose a free
test port for the pretend house and match `house` to it. The example assumes
7210. Give the pretend caller and the agent one matching test key. Keep the
caller limited to `read`, `control`, `lock`, `see_garage` and `see_alarm`.
Use the camera job's guarded listener
and the short source names. Point `pages` at one complete build whose client
uses the same origin. The wall's built-in polling covers the example data.
Run `together.sh --check` with the house source and built pages to check
the eleven pretend devices and the refusals. The installed app alone sends
garage and alarm orders directly to the house with its own screen key.
The agent has no ticket route, PIN rights or way to set an alarm. Leave
camera passes out until the agent can identify the screen that asked.
No WebSocket or motion source is wired here.
