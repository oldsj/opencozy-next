// The example has one signed-in parent. Like /views, it only lists that
// parent's own views and the family's. The display can see a subset.
import type { Display } from '../src/api/client';
import type { View } from '../src/routes/views';
import { cardLabels } from '../src/routes/view-cards';

export function pagesFor(display: Display, views: View[], parentId: string) {
  const mine = display.owner?.id === parentId;
  return display.viewIds.flatMap(id => {
    const view = views.find(v => v.id === id);
    if (!view || (view.mine && !mine)) return [];
    const cards = view.cards.filter(({ kind }) => {
      const scope = cardLabels[kind].scope;
      return scope ? display.scopes.includes(scope) : view.mine && mine;
    });
    return [{ id, name: view.name, cards, ...(view.mine && mine && { mine: true }) }];
  });
}
