// Signing in happens at /signin, outside the app: Google asks who it is, then the server sets the
// session and comes back to `next` (api/src/openapi.yaml, "Signing in").
import { APP_NAME } from './app-name';

/** The codes a failed sign-in comes back to /login with. */
const errorTexts = {
  no_adult: `No adult here uses that Google account. Try another one, or ask whoever set up ${APP_NAME}.`,
  sign_in_failed: 'Signing in didn’t finish. Try again.',
  kid_device: 'This is a child’s device. Sign in on your own phone or computer.',
} as const;
export type SignInError = keyof typeof errorTexts;

export function isSignInError(code: unknown): code is SignInError {
  return typeof code === 'string' && Object.hasOwn(errorTexts, code);
}

export function signInErrorText(code: SignInError): string {
  return errorTexts[code];
}

/** `next` as a path of this app, or `/`: never another site, the API or the sign-in itself. */
export function appPath(next: unknown): string {
  if (typeof next !== 'string' || !next.startsWith('/')) return '/';
  const url = URL.parse(next, window.location.origin);
  if (url?.origin !== window.location.origin) return '/';
  // `/.//other.test` resolves to the path `//other.test`, which is another site once redirected to.
  if (url.pathname.startsWith('//') || /^\/(api|signin|login)(\/|$)/.test(url.pathname)) return '/';
  return url.pathname + url.search;
}

/** Leaving the app for the sign-in; a seam for tests and the click-through, which have none. */
export const browser = {
  go(url: string) {
    window.location.assign(url);
  },
};

export function signIn(next: unknown) {
  browser.go(`/signin?next=${encodeURIComponent(appPath(next))}`);
}
