import { serveFeeds } from './feed';
import { makeOwner, owner } from './owner';

export { owner };

// The e2e owner (owner.ts), then the fixture calendar feed.
export default async function globalSetup() {
  // bin/app is an e2e build (make build-e2e), which refuses to run without OPENCOZY_E2E_BUILD.
  makeOwner('../bin/app', { ...process.env, LOG_LEVEL: 'warn', DATABASE_URL: process.env.DATABASE_URL ?? '', OPENCOZY_E2E_BUILD: '1' });
  const feeds = await serveFeeds();
  return () => new Promise<void>((resolve) => { feeds.close(() => { resolve(); }); });
}
