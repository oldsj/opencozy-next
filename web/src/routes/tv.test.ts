import { expect, it } from 'vitest';

import { fromWeekdays, openHours, toWeekdays } from './tv';

it('sends every day as no days', () => {
  expect(toWeekdays([])).toBeUndefined();
  expect(toWeekdays([0, 1, 2, 3, 4, 5, 6])).toBeUndefined();
  expect(openHours('21:00', '07:00', [5, 6])).toEqual({ start: '21:00', end: '07:00', days: ['fri', 'sat'] });
  expect(openHours('21:00', '07:00', [])).toEqual({ start: '21:00', end: '07:00' });
  expect(fromWeekdays(['sat', 'fri'])).toEqual([5, 6]);
});
