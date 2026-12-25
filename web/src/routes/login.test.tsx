import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { errorMessage } from '../api/client';
import { browser } from '../signin';
import { LoginPage } from './login';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('LoginPage', () => {
  it('goes to the sign-in and asks to come back to the page', async () => {
    const go = vi.spyOn(browser, 'go').mockImplementation(() => undefined);
    render(<LoginPage next="/inbox?a=1&b=2" />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
    expect(go).toHaveBeenCalledWith('/signin?next=%2Finbox%3Fa%3D1%26b%3D2');
  });
});

describe('errorMessage', () => {
  it('says when the request got no answer', () => {
    expect(errorMessage(undefined)).toMatch(/couldn’t reach the server/i);
    expect(errorMessage(new TypeError('Failed to fetch'))).toMatch(/couldn’t reach the server/i);
    expect(errorMessage({ error: { code: 'x', message: 'Nope.' } })).toBe('Nope.');
  });
});
