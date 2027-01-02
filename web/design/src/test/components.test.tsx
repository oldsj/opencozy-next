// Only what acts: a button or dialog that does something nobody asked for, and the days a limit applies on.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, expect, it, vi } from 'vitest';

import { Button, ConfirmDialog, DayPicker } from '..';

beforeAll(() => {
  // jsdom has <dialog> but not its modal methods.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
});

it('buttons never submit by accident', () => {
  render(<Button>Save for later</Button>);
  const button = screen.getByRole('button', { name: 'Save for later' });
  expect(button).toHaveAttribute('type', 'button');
});

it('a confirm dialog acts only on its confirm button', async () => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <ConfirmDialog open tone="danger" title="Archive Tablet time?" confirmLabel="Archive" onConfirm={onConfirm} onCancel={onCancel} />,
  );
  const dialog = screen.getByRole('alertdialog', { name: 'Archive Tablet time?' });
  await userEvent.click(within(dialog).getByRole('button', { name: 'Keep it' }));
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onConfirm).not.toHaveBeenCalled();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
  expect(onConfirm).toHaveBeenCalledOnce();
});

it('a day picker shows an empty list as every day, sends every day as [] and keeps one day', async () => {
  const user = userEvent.setup();
  const sent: number[][] = [];
  const { rerender } = render(<DayPicker label="Days" value={[]} onChange={(d) => sent.push(d)} />);
  expect(screen.getByRole('button', { name: 'Monday' })).toHaveAttribute('aria-pressed', 'true');
  await user.click(screen.getByRole('button', { name: 'Sunday' }));
  expect(sent.at(-1)).toEqual([1, 2, 3, 4, 5, 6]);
  rerender(<DayPicker label="Days" value={[0, 1, 2, 3, 4, 5]} onChange={(d) => sent.push(d)} />);
  await user.click(screen.getByRole('button', { name: 'Saturday' }));
  expect(sent.at(-1)).toEqual([]);
  rerender(<DayPicker label="Days" value={[3]} onChange={(d) => sent.push(d)} />);
  expect(screen.getByRole('button', { name: 'Wednesday' })).toBeDisabled();
});
