import { expect, it } from 'vitest';
import { fresh } from './frames';

it('only shows a picture for the first five seconds from the request', () => {
  expect(fresh(null, 10_000)).toBe(false);
  expect(fresh(10_000, 9_999)).toBe(false);
  expect(fresh(10_000, 10_000)).toBe(true);
  expect(fresh(10_000, 14_999)).toBe(true);
  expect(fresh(10_000, 15_000)).toBe(false);
  expect(fresh(10_000, 90_000)).toBe(false);
});
