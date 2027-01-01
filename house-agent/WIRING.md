# Joining the examples

The agent reads its paths from `example.json`. For a joint run, choose a free
test port for the pretend house and match `house` to it. The example assumes
7210. Give the pretend caller and the agent one matching test key. Keep the
caller limited to `read`, `control`, `lock`, `see_garage` and `see_alarm`.
Use the camera job's guarded listener
and the short source names. Point `pages` at one complete build whose client
uses the same origin. The wall's built-in polling covers the example data.
Make the catalog once with `house-agent new-catalog example.json`.
Run `together.sh --check` with the house source and built pages to check
the fifteen pretend devices, the two doors in one room and the refusals. The installed app alone sends
garage and alarm orders directly to the house with its own screen key.
The agent has no ticket route, PIN rights or way to set an alarm. Leave
camera passes out until the agent can identify the screen that asked.
No WebSocket or motion source is wired here.
