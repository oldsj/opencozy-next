// @dsCard group="Layout"
import { ListDetail, List, ListRow, ManageShell } from '../../src';

export function Default() {
  return (
    <ManageShell nav={null}>
      <ListDetail prompt="Choose a chore to edit"><List><ListRow title="Feed the cat" action={{ label: 'Edit Feed the cat', onClick: () => undefined }} /></List></ListDetail>
    </ManageShell>
  );
}
