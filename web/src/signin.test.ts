import { describe, expect, it } from 'vitest';

import { appPath } from './signin';

describe('appPath', () => {
  it('keeps a path of this app', () => {
    expect(appPath('/children/1/points?all=true')).toBe('/children/1/points?all=true');
  });

  it.each([
    undefined, '', 'chores', 'https://other.test/', '//other.test', '/\\other.test', '/\t/other.test', '/.//other.test',
    'javascript:alert(1)', '/api/auth/me', '/signin?next=/', '/login', '/x/../login',
  ])('never leaves for %j', (next) => {
    expect(appPath(next)).toBe('/');
  });
});
