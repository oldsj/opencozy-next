// @dsCard group="Dashboard"
import { AppFrame, DashboardGrid, DashboardItem, TopBar } from '../../src';

import { ThreePeople } from './PeopleBoard';
import { CalendarToday, HomeNow, MealsToday, TvsOnDisplay } from './Widget';

/** The standard wall (view with ?surface=kiosk), here without TVs: `fill` gives the last half the full width. */
export function StandardWall() {
  return (
    <AppFrame topBar={<TopBar time="4:12" date="Monday, September 14" householdName="Maple House" />}>
      <DashboardGrid fill aria-label="Today">
        <DashboardItem size="full">
          <ThreePeople />
        </DashboardItem>
        <DashboardItem size="half">
          <CalendarToday />
        </DashboardItem>
        <DashboardItem size="half">
          <MealsToday />
        </DashboardItem>
        <DashboardItem size="half">
          <HomeNow />
        </DashboardItem>
      </DashboardGrid>
    </AppFrame>
  );
}

/** A view on the wall display (view with ?surface=kiosk): the board, two halves side by side, then the rest. */
export function KitchenView() {
  return (
    <AppFrame topBar={<TopBar time="4:12" date="Monday, September 14" householdName="Maple House" />}>
      <DashboardGrid aria-label="Kitchen">
        <DashboardItem size="full">
          <ThreePeople />
        </DashboardItem>
        <DashboardItem size="half">
          <CalendarToday />
        </DashboardItem>
        <DashboardItem size="half">
          <MealsToday />
        </DashboardItem>
        <DashboardItem size="full">
          <HomeNow />
        </DashboardItem>
        <DashboardItem size="full">
          <TvsOnDisplay />
        </DashboardItem>
      </DashboardGrid>
    </AppFrame>
  );
}
