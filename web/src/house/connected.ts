import type { Personal, Source } from '../local-home';
import { Home, HomeLine, HouseCard } from './Home';
import { Office } from './Office';
import { inventory } from './catalog';
import { browserPad, createHouse, type House } from './client';
import { createPlayer, type LoadPicture } from './frames';
import { unreachable } from './house';
import type { Send, Stream } from './stream';

// A card's opaque ID is its only link to the cloud. The house gives it out
// and says what it stands for. Never save the resolved item with a view.
export function connect(send: Send, stream: Stream, load?: LoadPicture) {
  const house = createHouse(send);
  const player = createPlayer(house.guardPicture(load));
  const stop = house.start(stream);
  return {
    house, stop,
    parts(view: ReturnType<House['read']>, source: Source) {
      return {
        house, player, view, ...inventory(view), pad: source.pad ?? browserPad, training: source.training,
        personalKinds(parent: string | undefined): Personal[] {
          if (!parent || parent !== view.plans_owner) return [];
          return source.training ? ['tasks', 'hours', 'training'] : ['tasks', 'hours'];
        },
        Home, HomeLine, HouseCard, Office, warning: view.house === 'silent' ? unreachable(view.since) : undefined,
      };
    },
  };
}
