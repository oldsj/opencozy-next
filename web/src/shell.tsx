import { useQueryClient } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import {
  Bell,
  CalendarDays,
  ClipboardCheck,
  Ellipsis,
  Gift,
  Hourglass,
  House,
  Inbox,
  ListChecks,
  LogOut,
  MessageCircleQuestion,
  MonitorSmartphone,
  Plug,
  Settings,
  Smartphone,
  Sparkles,
  Sun,
  Thermometer,
  Tv,
  UserRound,
  Users,
  Utensils,
  BookOpen,
} from 'lucide-react';

import { Button, ManageNav, ManageShell, Notice, type ManageNavGroup, type ManageNavItem } from '@app/design';

import { $api, errorMessage, meQuery, useAttempts, type Me } from './api/client';
import { listenForNavigation, reportNavigation, showNativeControl, type NavigationOwner } from './api/native';
import { EditProvider, useDiscard } from './edits';
import { LocalHome, useLocalHome } from './local-home';
import { FamilyZone } from './offline/clock';
import { useHelp } from './routes/help/state';
import { TV_REFRESH_MS } from './routes/tv';

type Item = Omit<ManageNavItem, 'current'> & {
  /** Other pages that belong to this section (a child's points under Children). */
  also?: readonly RegExp[];
};

// Grouped by how often a parent reaches for them: the children's day, then the household's
// information, then setup done once.
const groups: readonly { label: string; items: readonly Item[] }[] = [
  {
    label: 'Family',
    items: [
      { href: '/', label: 'Overview', icon: Sun },
      { href: '/inbox', label: 'Inbox', icon: Inbox },
      { href: '/children', label: 'Children', icon: Users, also: [/^\/children\//] },
      { href: '/chores', label: 'Chores', icon: ClipboardCheck },
      { href: '/routines', label: 'Routines', icon: ListChecks },
      { href: '/rewards', label: 'Rewards', icon: Gift, also: [/^\/redemptions$/] },
      { href: '/screen-time', label: 'Screen time', icon: Hourglass },
      { href: '/learning', label: 'Learning', icon: Sparkles },
      { href: '/help', label: 'AI help', icon: MessageCircleQuestion },
    ],
  },
  {
    label: 'Home',
    items: [
      { href: '/home', label: 'Home', icon: House },
      { href: '/calendar', label: 'Calendar', icon: CalendarDays, also: [/^\/calendar\//, /^\/calendars$/] },
      { href: '/meals', label: 'Meals', icon: Utensils },
      { href: '/recipes', label: 'Recipes', icon: BookOpen, also: [/^\/recipes\//] },
      { href: '/tvs', label: 'TVs', icon: Tv },
      { href: '/home-tiles', label: 'Home tiles', icon: Thermometer },
    ],
  },
  {
    label: 'Setup',
    items: [
      { href: '/displays', label: 'Displays', icon: MonitorSmartphone, also: [/^\/views$/] },
      { href: '/devices', label: 'Devices', icon: Smartphone },
      { href: '/connections', label: 'Connections', icon: Plug },
      { href: '/parents', label: 'Parents', icon: UserRound },
      { href: '/household', label: 'Household', icon: Settings, also: [/^\/since-switch$/, /^\/help\/(setup|start)$/, /^\/claude$/] },
    ],
  },
];

/**
 * The navigation for the page at `path`: its section marked current (a child's points under
 * Children), and the inbox's count.
 */
export function manageGroups(path: string, waiting: number | undefined, connected = false, helpOn = false): ManageNavGroup[] {
  return groups.map((g) => {
    return {
      label: g.label,
      items: g.items.filter(({ href }) => (href !== '/home' || connected) && (href !== '/help' || helpOn)).map(({ also, ...item }) => ({
        ...item,
        current: item.href === path || (also?.some((re) => re.test(path)) ?? false),
        ...(item.href === '/inbox' && waiting ? { badge: waiting } : {}),
      })),
    };
  });
}

/** How many things wait for an adult: the inbox's items and the TVs asking who's watching. */
export function useWaiting(enabled = true) {
  const inbox = $api.useQuery('get', '/inbox', {}, { enabled, refetchInterval: TV_REFRESH_MS });
  if (!inbox.data) return undefined;
  return inbox.data.items.length + inbox.data.tvs.tvs.filter((t) => t.prompt).length;
}

// The signed-in adult's frame: the grouped navigation (a rail on wide screens, a bar with Menu on
// a phone), their account and Sign out, and the page.
export function AdultShell({ me }: { me: Me }) {
  const login = useRouterState({ select: state => state.location.pathname === '/login' });
  return <LocalHome key={me.household.id + '/' + me.adult.id} enabled={!login}><AdultPages me={me} /></LocalHome>;
}

function AdultPages({ me }: { me: Me }) {
  const local = useLocalHome();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const waiting = useWaiting();
  const help = useHelp(path === '/help/start' ? 'waiting' : 'shell').data;
  const navGroups = manageGroups(path, waiting, !!local, help?.available && help.on);
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [rail, setRail] = useState<boolean>();
  const [owner, setOwner] = useState<NavigationOwner>();

  useEffect(() => listenForNavigation((command) => {
    switch (command) {
      case 'toolbar':
      case 'rail':
        setOwner(command);
        break;
      case 'openInbox':
        setMenuOpen(false);
        void router.navigate({ to: '/inbox' });
        break;
      case 'openMenu':
        setMenuOpen(true);
        break;
    }
  }), [router]);
  useEffect(() => {
    if (rail !== undefined) reportNavigation(waiting ?? 0, rail);
  }, [waiting, rail]);

  const tools = owner === 'rail' && (
    <>
      <Button variant="quiet" aria-label="Notifications" onClick={() => { showNativeControl('openNotifications'); }}>
        <Bell aria-hidden="true" size={22} />
      </Button>
      <Button variant="quiet" aria-label="More" onClick={() => { showNativeControl('openMore'); }}>
        <Ellipsis aria-hidden="true" size={22} />
      </Button>
    </>
  );
  return (
    <EditProvider>
      <ManageShell
        nav={
          <ManageNav
            groups={navGroups}
            onRailChange={setRail}
            menu={{ open: menuOpen, setOpen: setMenuOpen }}
            externalToolbar={owner === 'toolbar'}
            railTools={tools}
            pinned={['/', '/inbox', '/children', '/chores', local ? '/home' : '/calendar']}
            shortcut="/inbox"
            renderLink={({ href, target, ...props }) => <Link to={href} {...props} {...(target ? { target } : {})} />}
            footer={<AccountFooter me={me} />}
          />
        }
      >
        <FamilyZone value={me.household.timeZone}>
          <Outlet />
        </FamilyZone>
      </ManageShell>
    </EditProvider>
  );
}

function AccountFooter({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const logout = $api.useMutation('post', '/auth/logout', {
    onSuccess: () => {
      // First where to go, then nobody is signed in: PageLayout (router.tsx) forgets the family.
      void navigate({ to: '/login', ignoreBlocker: true });
      queryClient.setQueryData(meQuery.queryKey, null);
    },
  });
  const signOut = useDiscard('page', () => { logout.mutate({}); });
  const others = $api.useMutation('post', '/auth/logout-others');
  const attempts = useAttempts();
  const signOutOthers = () => { others.mutate({ params: attempts.params('others') }, { onSettled: attempts.settleIfAnswered('others') }); };
  return (
    <div className="grid gap-2">
      <p className="m-0 flex items-center gap-2 px-3 text-meta text-muted-foreground">
        <UserRound aria-hidden="true" size={18} />
        <span className="min-w-0 truncate">{me.adult.name}</span>
      </p>
      {logout.error && <Notice tone="error">{errorMessage(logout.error)}</Notice>}
      <Button variant="quiet" disabled={logout.isPending} onClick={signOut}>
        <LogOut aria-hidden="true" size={18} />
        {logout.isPending ? 'Signing out…' : 'Sign out'}
      </Button>
      {others.error && <Notice tone="error">{errorMessage(others.error)}</Notice>}
      {others.isSuccess ? (
        <Notice tone="success">Your other browsers are signed out. Phones stay signed in: sign those out under Devices.</Notice>
      ) : (
        <Button variant="quiet" disabled={others.isPending} onClick={signOutOthers}>
          {others.isPending ? 'Signing out…' : 'Sign out everywhere else'}
        </Button>
      )}
    </div>
  );
}
