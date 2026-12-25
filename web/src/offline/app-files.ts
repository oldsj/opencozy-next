// The wall and a child's page open without a network: a service worker keeps the app's own files
// (worker.js, built as /sw.js). It holds nothing of the family, and only these two pages use it, so
// an old copy can never get between a parent and the app.
const pages = ['/display', '/kid'];

// The CSP takes only a TrustedScriptURL here in browsers that know them.
interface TrustedTypes {
  createPolicy(name: string, rules: { createScriptURL(url: string): string }): { createScriptURL(url: string): string };
}

export function keepAppFiles() {
  const scope = pages.find((page) => page === window.location.pathname);
  if (!scope || !('serviceWorker' in navigator)) return;
  const { trustedTypes } = window as { trustedTypes?: TrustedTypes };
  const url = trustedTypes?.createPolicy('service-worker', { createScriptURL: () => '/sw.js' }).createScriptURL('') ?? '/sw.js';
  // Without it (a private window, a full disk) the page only needs the network to open.
  navigator.serviceWorker.register(url, { scope }).catch(() => undefined);
}
