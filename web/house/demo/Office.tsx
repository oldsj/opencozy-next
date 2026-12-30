import { Picture } from '../src/Cameras';
import { doorIcons } from '../src/Door';
import { doorStatus } from '../src/doors';
import { cardsFor, tabsFor } from '../src/views';
import { localCards, office, useChoices } from './view-state';
import { initialList } from './cottage';
import { needsPin } from '../src/client';
import { time, unreachable, useHouse } from '../src/house';
import { household } from '../../demo/family';
import { useNow } from '../../src/offline/clock';
import './office.css';

const tasks = [['4:45 PM', 'Send the garden plan'], ['5:30 PM', 'Pick up the library books'], ['7:00 PM', 'Order seeds'], ['8:15 PM', 'Pack for tomorrow']];
const projects = [['Trail map', 8, 12], ['Field guide', 5, 10], ['Signs', 3, 4]] as const;

export function Office({ absent, offline }: { absent: boolean; offline: boolean }) {
  const { view } = useHouse();
  const now = new Date(useNow());
  const { views } = useChoices();
  const [active] = tabsFor(views, office);
  if (!active) return null;
  const catalog = localCards(view, initialList);
  const cards = cardsFor(active, office, new Set(catalog.keys()));
  const personal = cards.flatMap(c => c.kind === 'personal' ? [c.card] : []);
  const items = cards.flatMap(c => c.kind === 'house' ? [catalog.get(c.houseCardId)] : []);
  const doors = items.flatMap(item => item?.kind === 'door' ? [item.entrance] : []);
  const cameras = items.flatMap(item => item?.kind === 'cameras' ? item.cameras : item?.kind === 'camera' ? [item.camera] : []);
  return (
    <main className="office">
      <header><h1>{household.name}</h1>
        <span>{now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</span>
        <time>{time(now.toISOString())}</time>
      </header>
      {absent ? personal.includes('tasks') && <section className="office-day"><h2>Today</h2>{tasks.map(([at, task]) => <p key={at}>{at} · {task}</p>)}</section>
        : view.house === 'silent' ? <p className="office-day">Not known · {unreachable(view.since)}</p>
        : <div className="office-cams">
          {cameras.map(c => <figure key={c.name}>
            {needsPin(c) ? <><p>Use the app to see this camera.</p><figcaption>{c.label}<small>PIN</small></figcaption></>
              : <Picture camera={c} live>{(picture, current) => <>
                {picture}
                <figcaption>{c.label}<small>{c.moved_at ? 'Movement · ' + time(c.moved_at) : current && 'Live'}</small></figcaption>
              </>}</Picture>}
          </figure>)}
          <div className="office-door">
            {doors.map(entry => {
              const { tone, text, reason } = doorStatus(entry);
              const Icon = doorIcons[tone];
              return <section className={tone} key={entry.id}>
                {doors.length === 1 && <Icon size={42} />}<h2>{entry.title}</h2><p>{text}</p>
                {reason && <small>{reason}</small>}
              </section>;
            })}
            {doors.some(entry => entry.lock) && <small>Unlock in the app or at the door.</small>}
          </div>
        </div>}
      {personal.includes('training') && <footer><div><small>Today’s training</small>Easy run</div><div><small>Distance</small>3.2 mi</div>
        <div><small>Time</small>32 min</div><div><small>Next · 6:30 PM</small>Stretch · 10 min</div></footer>}
      <aside>
        {offline && <p className="late">Offline since 4:10 PM · Saved plans</p>}
        {personal.includes('tasks') && <section><h2 className="late">Overdue</h2><p>Return the paint samples<small>Due Monday</small></p></section>}
        {!absent && personal.includes('tasks') && <section><h2>Today</h2>{tasks.map(([at, task]) => <p key={at}><small>{at}</small>{task}</p>)}</section>}
        {personal.includes('hours') && <section><h2>Work this week</h2>{projects.map(([name, value, max]) => <div key={name}>
          <p>{name}<small>{value} of {max} hr</small></p><progress value={value} max={max} aria-label={name} /></div>)}
        </section>}
      </aside>
    </main>
  );
}
