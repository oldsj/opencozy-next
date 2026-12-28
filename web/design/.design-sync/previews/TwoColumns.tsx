// @dsCard group="Layout"
import { TwoColumns, List, ListRow, ManageShell, Section } from '../../src';

export function Default() {
  return (
    <ManageShell nav={null}>
      <TwoColumns secondary={<Section title="TVs"><List><ListRow title="Den" meta="Off" /></List></Section>}><Section title="Waiting for you"><List><ListRow title="Feed the cat" meta="Abby" /></List></Section></TwoColumns>
    </ManageShell>
  );
}
