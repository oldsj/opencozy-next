// @dsCard group="Dashboard"
import { DashboardGrid, DashboardItem, Widget } from '../../src';

/** The two sizes. A half on its own row keeps its width. */
export function Sizes() {
  return (
    <DashboardGrid aria-label="Sizes">
      <DashboardItem size="half">
        <Widget title="Calendar">Half</Widget>
      </DashboardItem>
      <DashboardItem size="half">
        <Widget title="Meals">Half</Widget>
      </DashboardItem>
      <DashboardItem size="full">
        <Widget title="TVs">Full</Widget>
      </DashboardItem>
      <DashboardItem size="half">
        <Widget title="Home">Half</Widget>
      </DashboardItem>
    </DashboardGrid>
  );
}
