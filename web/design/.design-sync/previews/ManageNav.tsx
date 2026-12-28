// @dsCard group="Layout"
import { Button, ManageNav } from '../../src';
import { manageGroups } from './fixtures-manage';

/** Resize the window: in ManageShell, a bar, pinned destinations from 40rem, every link from 64rem. */
export function OnChores() {
  return (
    <ManageNav
      groups={manageGroups('/manage/chores')}
      shortcut="/manage/inbox"
      pinned={['/manage/inbox', '/manage/children', '/manage/chores', '/manage/calendar']}
      back={{ href: '/today', label: 'Back to family' }}
      footer={<Button variant="quiet">Sign out</Button>}
    />
  );
}

export function OnInbox() {
  return <ManageNav groups={manageGroups('/manage/inbox', 0)} shortcut="/manage/inbox" back={{ href: '/today', label: 'Back to family' }} />;
}
