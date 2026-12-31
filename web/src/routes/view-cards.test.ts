import { expect, it } from 'vitest';

import { withCard, type ViewCard } from './view-cards';

const day = (childId?: string): ViewCard => ({ kind: 'today', size: 'full', ...(childId && { childId }) });
const meals: ViewCard = { kind: 'meals', size: 'half' };

it('never has all children’s day and one child’s in the same view', () => {
  expect(withCard([day(), meals], day('robin'))).toEqual([day('robin'), meals]);
  expect(withCard([day('robin'), meals], day('wren'))).toEqual([day('robin'), meals, day('wren')]);
  expect(withCard([meals, day('robin'), day('wren')], day())).toEqual([meals, day()]);
});
