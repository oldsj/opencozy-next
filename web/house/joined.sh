#!/bin/sh
# Run from any directory. The two flags let the build and the loopback check run on different machines.
set -eu
here=$(cd "$(dirname "$0")" && pwd -P)
agent=$(cd "$here/../../house-agent" && pwd -P)
if [ "${1-}" = "--built" ]; then
  shift
else
  (cd "$here/.." && pnpm install --frozen-lockfile && pnpm exec vite build --config house/joined/vite.config.ts)
  if [ "${1-}" = "--build-only" ]; then exit 0; fi
fi

if [ "$#" -ne 1 ]; then
  echo "Usage: joined.sh [--build-only | --built] HOUSE_SOURCE" >&2
  exit 2
fi
# The launcher owns the temporary settings, checks the event stream, orders
# and JPEG, and stops only its own children on completion or interruption.
exec "$agent/together.sh" --check "$1" "$here/dist-joined" "$agent/cameras"
