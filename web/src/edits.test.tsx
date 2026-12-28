import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';

import { EditProvider, EditSheet, useOpenEditor } from './edits';

vi.mock('@tanstack/react-router', () => ({ useBlocker: vi.fn() }));

function Example() {
  const [name, setName] = useState('Feed the cat');
  const choose = useOpenEditor();
  return (
    <>
      <button onClick={choose(() => { setName('Set the table'); })}>Next chore</button>
      <EditSheet open title="Edit chore" draft={name} onClose={() => { setName(''); }}>
        <input aria-label="Chore" value={name} onChange={(e) => { setName(e.target.value); }} />
      </EditSheet>
    </>
  );
}

it('keeps a changed form until the user agrees to discard it', async () => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
  const user = userEvent.setup();
  render(<EditProvider><Example /></EditProvider>);
  const name = screen.getByLabelText('Chore');
  await user.type(name, ' and');
  await user.click(screen.getByText('Next chore'));
  await user.click(screen.getByText('Keep editing'));
  expect(name).toHaveValue('Feed the cat and');
  await user.click(screen.getByText('Next chore'));
  await user.click(screen.getByText('Discard changes'));
  expect(name).toHaveValue('Set the table');
});
