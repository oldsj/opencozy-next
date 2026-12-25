import { useQuery } from '@tanstack/react-query';
import { Compass } from 'lucide-react';

import { AppFrame, EmptyState } from '@app/design';

import { meQuery } from '../api/client';
import { RouterButtonLink } from '../link';
import { read, storage, type Place } from '../offline/saved';

const has = (place: Place) => read(storage.name(place))?.day !== undefined;

// An address the app doesn't have. A child's page and a wall are known by the day they saved here; a parent
// who is signed in comes before both, because their own browser may have shown a wall once.
export function NotFoundPage() {
  const { data: me, isPending } = useQuery(meQuery);
  const home = me ? '/' : has('kid') ? '/kid' : has('display') ? '/display' : '/';
  return (
    <AppFrame contentClassName="grid place-content-center">
      <EmptyState
        icon={Compass}
        title="There’s no page here"
        description="The address may have a typo, or the page has moved."
        action={isPending ? undefined : <RouterButtonLink to={home} variant="primary">Go to the start</RouterButtonLink>}
      />
    </AppFrame>
  );
}
