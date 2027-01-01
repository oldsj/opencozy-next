// @dsCard group="Layout"
import { TwoColumns, List, ListRow, ManageShell, Section } from '../../src';

export function Default() {
  return (
    <ManageShell nav={null}>
      <TwoColumns secondary={<Section title="TVs"><List><ListRow title="Den" meta="Off" /></List></Section>}><Section title="Waiting for you"><List><ListRow title="Feed the cat" meta="Abby" /></List></Section></TwoColumns>
    </ManageShell>
  );
}

export function Reading() {
  return (
    <ManageShell nav={null}>
      <TwoColumns keepPlace secondary={
        <Section title="Dinners">
          <List>{['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day) => (
            <ListRow key={day} title={day} meta="Nothing planned" />
          ))}</List>
        </Section>
      }>
        <Section title="Meals"><p>Scroll to a day and change the width to keep your place.</p></Section>
      </TwoColumns>
    </ManageShell>
  );
}
