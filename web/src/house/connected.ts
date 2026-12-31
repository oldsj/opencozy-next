import type { Source } from '../local-home';
import { Home, HomeLine, HouseCard } from './Home';
import { Office } from './Office';
import { inventory, type HouseItem } from './catalog';
import { browserPad, createHouse, type House } from './client';
import { createPlayer, type LoadPicture } from './frames';
import { unreachable } from './house';
import type { Send, Stream } from './stream';

// A card's opaque ID is its only link to the cloud. Never derive one
// from a label or a device name, or save the resolved item with a view.
export function connect(send: Send, stream: Stream, load?: LoadPicture) {
  const house = createHouse(send);
  const player = createPlayer(house.guardPicture(load));
  const stop = house.start(stream);
  return {
    house, stop,
    parts(view: ReturnType<House['read']>, source: Source) {
      const items = inventory(view);
      const catalog = new Map<string, HouseItem>();
      const byKey = new Map(items.map(item => [item.key, item]));
      for (const [id, key] of source.catalog ?? []) {
        const item = byKey.get(key);
        if (item) catalog.set(id, item);
      }
      return {
        house, player, view, catalog, items, pad: source.pad ?? browserPad, office: source.office, personalKinds: source.personalKinds,
        Home, HomeLine, HouseCard, Office, warning: view.house === 'silent' ? unreachable(view.since) : undefined,
      };
    },
  };
}
