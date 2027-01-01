import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import {
  Navigate,
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
  useMatches,
  useRouter,
  type RouterHistory,
  useParams,
} from '@tanstack/react-router';

import { APP_NAME } from './app-name';
import { meQuery, onSignedOut } from './api/client';
import { AdultShell } from './shell';
import { LoginPage } from './routes/login';
import { NotFoundPage } from './routes/not-found';
import { appPath, isSignInError, type SignInError } from './signin';
import { HomePage, HousePage } from './routes/home';
import { ClaudePage } from './routes/claude/settings';
import { Questions } from './routes/help/questions';
import { HelpGate, StartHelp } from './routes/help/start';
import { SetupHelp } from './routes/help/setup';
import { offerHelp, useHelp } from './routes/help/state';
import { HomeTilesPage } from './routes/home-tiles';
import { DisplayPage } from './routes/display';
import { ChildrenPage } from './routes/children';
import { ChoresPage } from './routes/chores';
import { RoutinesPage } from './routes/routines';
import { InboxPage } from './routes/inbox';
import { ParentsPage } from './routes/parents';
import { PointsPage } from './routes/points';
import { RewardsPage } from './routes/rewards';
import { ScreenTimePage } from './routes/screen-time';
import { SinceSwitchPage } from './routes/since-switch';
import { RedemptionsPage } from './routes/redemptions';
import { HouseholdPage } from './routes/household';
import { DevicesPage } from './routes/devices';
import { DisplaysPage } from './routes/displays';
import { ViewsPage } from './routes/views';
import { DeviceExpiredPage, KidPage } from './routes/kid';
import { MealsPage } from './routes/meals';
import { RecipesPage } from './routes/recipes';
import { CalendarEventPage, CalendarPage, CalendarsPage } from './routes/calendar';
import { googleOutcomes, type GoogleOutcome } from './routes/calendar-google';
import { ConnectionsPage } from './routes/connections';
import { LearningPage } from './routes/learning';
import { TvsPage } from './routes/tvs';

interface RouterContext {
  queryClient: QueryClient;
}

// Every page names itself in the tab: its route's staticData.title.
function Root() {
  const matches = useMatches();
  const title = matches.findLast((m) => m.staticData.title)?.staticData.title;
  useEffect(() => {
    document.title = title ? `${title} · ${APP_NAME}` : APP_NAME;
  }, [title]);
  return <Outlet />;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Root,
});

// Signed-in pages: redirect to /login when there is no session. The server enforces this
// independently; this only spares the user a page of errors.
async function signedIn({ context, location }: { context: RouterContext; location: { href: string } }) {
  const me = await context.queryClient.query({ ...meQuery, staleTime: 'static' });
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router's redirect is thrown by design
  if (!me) throw redirect({ to: '/login', search: location.href === '/' ? {} : { next: location.href } });
  return { me };
}

// Signed in: the adult shell, with its navigation. Signed out: the sign-in page in one quiet column, and
// nothing of the family, on the screen or in memory. Whoever signs out, or finds the session ended, only
// sets `me` to null; the rest happens here, once the shell and the page in it are gone and ask nothing more.
function PageLayout(): ReactNode {
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useQuery(meQuery).data;
  const onSignIn = useMatches({ select: (matches) => matches.some((m) => m.staticData.signIn) });
  useEffect(() => {
    if (me !== null) return;
    const kept = queryClient.getQueryCache().find({ queryKey: meQuery.queryKey });
    queryClient.removeQueries({ predicate: (q) => q !== kept });
    queryClient.getMutationCache().clear();
    router.clearCache();
    const { pathname, href } = router.latestLocation;
    if (pathname !== '/login') void router.navigate({ to: '/login', search: { ended: true, next: href } });
  }, [me, queryClient, router]);
  if (me) return <AdultShell me={me} />;
  if (me === null && !onSignIn) return null;
  return (
    <main className="oc-reading-page mx-auto max-w-2xl">
      <Outlet />
    </main>
  );
}

// Every page except the wall display sits in one reading column.
const pageRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'page',
  component: PageLayout,
});

// The adult's overview: what's waiting, each child's day, the screens.
const homeRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/',
  staticData: { title: 'Overview' },
  beforeLoad: signedIn,
  component: function Home() {
    const { me } = homeRoute.useRouteContext();
    const help = useHelp();
    if (help.isLoading) return <p role="status">One moment…</p>;
    if (offerHelp(help.data)) return <Navigate to="/help/start" replace />;
    return <HomePage me={me} />;
  },
});

const claudeRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/claude',
  staticData: { title: 'In the Claude app' },
  beforeLoad: signedIn,
  component: ClaudePage,
});

const helpRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/help',
  staticData: { title: 'AI help' },
  beforeLoad: signedIn,
  component: () => (
    <HelpGate>{(help) => help.on ? <Questions /> : <Navigate to={help.yours === 'no' ? '/household' : '/help/start'} replace />}</HelpGate>
  ),
});

const startHelpRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/help/start',
  staticData: { title: 'Household' },
  beforeLoad: signedIn,
  component: () => <HelpGate>{(help) => <StartHelp help={help} />}</HelpGate>,
});

const setupHelpRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/help/setup',
  staticData: { title: 'Household' },
  beforeLoad: signedIn,
  component: () => <HelpGate>{(help) => <SetupHelp help={help} />}</HelpGate>,
});

const loginRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/login',
  staticData: { title: 'Sign in', signIn: true },
  // ?ended=true: sent here because the session ended. ?error=<code>: a sign-in that failed.
  // ?next=<path>: the page to come back to.
  validateSearch: (search: Record<string, unknown>): { ended?: boolean; error?: SignInError; next?: string } => ({
    ...(search.ended === true ? { ended: true } : {}),
    ...(isSignInError(search.error) ? { error: search.error } : {}),
    ...(appPath(search.next) !== '/' ? { next: appPath(search.next) } : {}),
  }),
  component: function Login() {
    const search = loginRoute.useSearch();
    return <LoginPage ended={search.ended === true} error={search.error} next={search.next} />;
  },
});

// Manage: the household's wall displays.
const displaysRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/displays',
  staticData: { title: 'Displays' },
  beforeLoad: signedIn,
  component: DisplaysPage,
});

// Manage: which cards the displays show.
const viewsRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/views',
  staticData: { title: 'Views' },
  beforeLoad: signedIn,
  component: ViewsPage,
});

// Manage: children and their chores.
const choresRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/chores',
  staticData: { title: 'Chores' },
  beforeLoad: signedIn,
  component: ChoresPage,
});

const routinesRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/routines',
  staticData: { title: 'Routines' },
  beforeLoad: signedIn,
  component: RoutinesPage,
});

// Manage: approve what the children finished.
const inboxRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/inbox',
  staticData: { title: 'Inbox' },
  beforeLoad: signedIn,
  component: InboxPage,
});

// Manage: the children, each with their points.
const childrenRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/children',
  staticData: { title: 'Children' },
  beforeLoad: signedIn,
  component: ChildrenPage,
});

// Manage: one child's points history.
const pointsRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/children/$childId/points',
  staticData: { title: 'Points' },
  beforeLoad: signedIn,
  component: function Points() {
    return <PointsPage childId={pointsRoute.useParams().childId} />;
  },
});

// Manage: the week's meals, and the recipes they use.
const mealsRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/meals',
  staticData: { title: 'Meals' },
  beforeLoad: signedIn,
  validateSearch: (search: Record<string, unknown>): { week?: string } =>
    typeof search.week === 'string' && /^\d{4}-\d\d-\d\d$/.test(search.week) ? { week: search.week } : {},
  component: function Meals() {
    const { week } = mealsRoute.useSearch();
    return <MealsPage key={week} initialWeek={week} />;
  },
});

const recipesRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/recipes',
  staticData: { title: 'Recipes' },
  beforeLoad: signedIn,
  component: function Recipes() {
    return <RecipesPage selected={useParams({ strict: false }).recipeId} />;
  },
});

// One recipe, beside the list, which its parent draws.
const recipeRoute = createRoute({
  getParentRoute: () => recipesRoute,
  path: '$recipeId',
  staticData: { title: 'Recipe' },
});

// Manage: rewards.
const rewardsRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/rewards',
  staticData: { title: 'Rewards' },
  beforeLoad: signedIn,
  component: RewardsPage,
});

// Manage: rewards chosen and approved, to give or cancel; and the household's settings.
const redemptionsRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/redemptions',
  staticData: { title: 'Chosen rewards' },
  beforeLoad: signedIn,
  component: RedemptionsPage,
});
// Manage: the children's iPad time, allowed hours and blocked websites.
const screenTimeRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/screen-time',
  staticData: { title: 'Screen time' },
  beforeLoad: signedIn,
  component: ScreenTimePage,
});
const parentsRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/parents',
  staticData: { title: 'Parents' },
  beforeLoad: signedIn,
  component: ParentsPage,
});
const householdRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/household',
  staticData: { title: 'Household' },
  beforeLoad: signedIn,
  component: HouseholdPage,
});

// Reached from Household, and by its address after a way back, when Household has nothing to show.
const sinceSwitchRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/since-switch',
  staticData: { title: 'Changed since the switch' },
  beforeLoad: signedIn,
  component: SinceSwitchPage,
});

// Manage: the week's events, one event and who it's for, and the followed calendars.
const calendarRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/calendar',
  staticData: { title: 'Calendar' },
  beforeLoad: signedIn,
  component: CalendarPage,
});

const calendarEventRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/calendar/events/$eventId',
  staticData: { title: 'Event' },
  beforeLoad: signedIn,
  component: function CalendarEvent() {
    const { eventId } = calendarEventRoute.useParams();
    return <CalendarEventPage key={eventId} eventId={eventId} />;
  },
});

const calendarsRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/calendars',
  staticData: { title: 'Calendars' },
  // ?google=<outcome>&connection=<id>: back from connecting Google.
  validateSearch: (search: Record<string, unknown>): { google?: GoogleOutcome; connection?: string } => {
    const google = googleOutcomes.find((o) => o === search.google);
    const connection = typeof search.connection === 'string' && /^[0-9a-f-]{36}$/.test(search.connection) ? search.connection : undefined;
    return google ? { google, ...(connection ? { connection } : {}) } : {};
  },
  beforeLoad: signedIn,
  component: function Calendars() {
    const { google, connection } = calendarsRoute.useSearch();
    return <CalendarsPage google={google} connection={connection} />;
  },
});

// Manage: services, assistants and learning apps, each with its own key.
const connectionsRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/connections',
  staticData: { title: 'Connections' },
  beforeLoad: signedIn,
  component: ConnectionsPage,
});

// Manage: learning award rules and players.
const learningRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/learning',
  staticData: { title: 'Learning' },
  beforeLoad: signedIn,
  component: LearningPage,
});

// Manage: the TVs, who is watching, and opening them.
const tvsRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/tvs',
  staticData: { title: 'TVs' },
  beforeLoad: signedIn,
  component: TvsPage,
});

const houseRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/home',
  staticData: { title: 'Home' },
  beforeLoad: signedIn,
  component: HousePage,
});

// Manage: which values the house may send to the wall.
const homeTilesRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/home-tiles',
  staticData: { title: 'Home tiles' },
  beforeLoad: signedIn,
  component: HomeTilesPage,
});

// Manage: the children's iPads and phones.
const devicesRoute = createRoute({
  getParentRoute: () => pageRoute,
  path: '/devices',
  staticData: { title: 'Devices' },
  beforeLoad: signedIn,
  component: DevicesPage,
});

// The kid view in a child's iPad app (signed in as the device), and where a used link lands.
const kidRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/kid',
  staticData: { title: 'Today' },
  component: KidPage,
});
const deviceExpiredRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/device/expired',
  staticData: { title: 'One moment' },
  component: DeviceExpiredPage,
});

// The wall display itself: pairs, then shows the household's day. No adult sign-in.
const displayRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/display',
  staticData: { title: 'Wall display' },
  component: DisplayPage,
});

const routeTree = rootRoute.addChildren([
  pageRoute.addChildren([homeRoute, loginRoute, displaysRoute, viewsRoute, childrenRoute, choresRoute, routinesRoute, inboxRoute, pointsRoute, mealsRoute, recipesRoute.addChildren([recipeRoute]), rewardsRoute, calendarRoute, calendarEventRoute, calendarsRoute, connectionsRoute, learningRoute, devicesRoute, redemptionsRoute, screenTimeRoute, parentsRoute, householdRoute, sinceSwitchRoute, tvsRoute, houseRoute, homeTilesRoute, helpRoute, startHelpRoute, setupHelpRoute, claudeRoute]),
  displayRoute,
  kidRoute,
  deviceExpiredRoute,
]);

/** `history` only for the click-through (web/demo), which keeps its address elsewhere. */
export function createAppRouter(queryClient: QueryClient, history?: RouterHistory) {
  const router = createRouter({ routeTree, context: { queryClient }, defaultPreload: 'intent', defaultNotFoundComponent: NotFoundPage, ...(history ? { history } : {}) });
  // A 401 on a signed-in page: PageLayout goes to the sign-in page.
  onSignedOut(() => { queryClient.setQueryData(meQuery.queryKey, null); });
  return router;
}

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    title?: string;
    /** The sign-in page: the one page that shows to nobody in particular. */
    signIn?: boolean;
  }
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
