// @dsCard group="Today"
import { CheckCircle } from '../../src';

export function States() {
  return (
    <div className="flex gap-3">
      <CheckCircle label="Feed the cat" checked={false} />
      <CheckCircle label="Saving: Feed the cat" status="sending" checked={false} />
      <CheckCircle label="Feed the cat" status="held" checked />
      <CheckCircle label="Feed the cat" status="pending" checked />
      <CheckCircle label="Feed the cat" status="complete" checked />
      <CheckCircle label="Try again: Feed the cat" status="failed" />
    </div>
  );
}

/** A choice, not a chore: only `checked`, and a tap changes it. */
export function Chosen() {
  return (
    <div className="flex gap-3">
      <CheckCircle label="Abby" checked onClick={() => undefined} />
      <CheckCircle label="Ezra" checked={false} onClick={() => undefined} />
    </div>
  );
}
