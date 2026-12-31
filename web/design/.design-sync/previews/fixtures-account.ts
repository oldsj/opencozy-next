/** Sign-in and account, fictional data. */
import { APP_NAME } from './fixtures-app';

/** A parent phone's app session: a 90-day bearer, listed so it can be signed out from the web. */
export interface PhoneSession {
  id: string;
  deviceName: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  pushEnabled: boolean;
}

export const me = { name: 'Sam', email: 'sam@example.test' };

export const phoneSessions: PhoneSession[] = [
  { id: 'ps1', deviceName: 'Sam’s iPhone', createdAt: 'Sep 3', lastUsedAt: '5 minutes ago', expiresAt: 'Dec 2', pushEnabled: true },
  { id: 'ps2', deviceName: 'Old iPhone', createdAt: 'Jun 18', lastUsedAt: 'Aug 1', expiresAt: 'Sep 16', pushEnabled: false },
];

/** Why a sign-in failed, in words, keyed by the code /login comes back with. */
export const signInErrorText = {
  no_adult: `No adult here uses that Google account. Try another one, or ask whoever set up ${APP_NAME}.`,
  sign_in_failed: 'Signing in didn’t finish. Try again.',
  kid_device: 'This is a child’s device. Sign in on your own phone or computer.',
} as const;
