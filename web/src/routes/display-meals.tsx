import { useQuery } from '@tanstack/react-query';
import { UtensilsCrossed } from 'lucide-react';

import { EmptyState, List, ListRow, Widget } from '@app/design';

import { client } from '../api/client';
import { dayIn } from '../offline/clock';
import { useDevice, usePoll } from '../offline/on-device';
import { keep } from '../offline/saved';
import { slotLabels, slots } from './meals';

// The wall display's Meals: what there is to eat today. The whole week is saved, so it also has
// tomorrow's while OpenCozy can't be reached.
export function DisplayMeals({ at }: { at: number }) {
  const { who } = useDevice();
  const week = useQuery({
    queryKey: ['display', 'meals'],
    queryFn: async () => {
      const { data } = await client.GET('/meals');
      if (!data) throw new Error('The meals could not be loaded.');
      return data;
    },
    refetchInterval: usePoll(60_000),
    ...keep,
  }).data;
  if (!who || !week) return null;
  const today = week.days.find((d) => d.date === dayIn(who.household.timeZone, at));
  return (
    <Widget title="Meals" icon={UtensilsCrossed}>
      {today?.meals.length ? (
        <List aria-label="Today’s meals">
          {slots.map((slot) => {
            const meal = today.meals.find((m) => m.slot === slot);
            return meal && <ListRow key={slot} title={meal.title} meta={[slotLabels[slot], meal.note].filter(Boolean).join(' · ')} />;
          })}
        </List>
      ) : (
        <EmptyState title={today ? 'Nothing planned today' : 'This week’s meals aren’t here yet'} />
      )}
    </Widget>
  );
}
