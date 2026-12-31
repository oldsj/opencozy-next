import { CalendarCheck, Clock, Footprints } from 'lucide-react';
import { ProgressBar, Widget, profileClass } from '@app/design';

const tasks = [['4:45 PM', 'Send the garden plan'], ['5:30 PM', 'Pick up the library books'], ['7:00 PM', 'Order seeds'], ['8:15 PM', 'Pack for tomorrow']];
const projects = [['Trail map', 8, 12], ['Field guide', 5, 10], ['Signs', 3, 4]] as const;

export const plans = {
  tasks: (
    <Widget title="Today" icon={CalendarCheck}>
      <div className="grid gap-3">
        <p className="text-danger-ink"><strong>Overdue</strong> · Return the paint samples</p>
        {tasks.map(([at, task]) => <p className="flex flex-wrap items-baseline gap-x-3" key={at}><small className="min-w-20 text-muted-foreground">{at}</small>{task}</p>)}
      </div>
    </Widget>
  ),
  hours: (
    <Widget title="Work this week" icon={Clock}>
      <div className="grid gap-3">
        {projects.map(([name, value, max]) => <div key={name}>
          <p className="flex flex-wrap justify-between gap-1">{name}<small>{value} of {max} hr</small></p>
          <ProgressBar className={profileClass('teal')} value={value} max={max} label={name} />
        </div>)}
      </div>
    </Widget>
  ),
  training: (
    <Widget title="Today’s training" icon={Footprints}>
      <div className="flex flex-wrap justify-between gap-2">
        <strong>Easy run</strong><span>3.2 mi · 32 min</span><span>Next at 6:30 PM · Stretch for 10 min</span>
      </div>
    </Widget>
  ),
};
