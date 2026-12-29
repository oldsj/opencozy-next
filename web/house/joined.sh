#!/bin/sh
# Run from any directory. The two flags let the build and the loopback check run on different machines.
set -eu
here=$(cd "$(dirname "$0")" && pwd -P)
trees=$(cd "$here/../../.." && pwd -P)
if [ "${1-}" = "--built" ]; then
  shift
else
  (cd "$here/.." && pnpm install --frozen-lockfile && pnpm exec vite build --config house/joined/vite.config.ts)
  if [ "${1-}" = "--build-only" ]; then exit 0; fi
fi

if [ "$#" -eq 0 ]; then
  set -- "$trees/opencozy-next-house-agent/house-agent" "$trees/home-nextgen-lists" "$trees/opencozy-next-cameras/house-agent/cameras"
fi
if [ "$#" -ne 3 ]; then
  echo "Usage: joined.sh [--build-only | --built] [AGENT_DIR HOUSE_SOURCE CAMERA_DIR]" >&2
  exit 2
fi
# The launcher owns the temporary settings, checks the event stream, orders
# and JPEG, and stops only its own children on completion or interruption.
exec "$1/together.sh" --check "$2" "$here/dist-joined" "$3"
