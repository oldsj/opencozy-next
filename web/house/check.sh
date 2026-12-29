#!/usr/bin/env bash
# Run from web, with the workspace's Node and pnpm on PATH.
set -eu
pnpm install --frozen-lockfile
pnpm exec tsc -p house
pnpm exec eslint house/src house/demo house/joined house/vite.config.ts
pnpm exec vitest run --config house/vite.config.ts
pnpm exec vite build --config house/vite.config.ts
