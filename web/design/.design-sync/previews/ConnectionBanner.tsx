// @dsCard group="Feedback"
import { APP_NAME } from './fixtures-app';
import { Button, ConnectionBanner } from '../../src';

export function Stale() {
  return (
    <ConnectionBanner
      app={APP_NAME}
      status="stale"
      lastUpdated="4:12 pm"
      actions={
        <Button variant="secondary">
          Try again
        </Button>
      }
    />
  );
}

export function Offline() {
  return <ConnectionBanner app={APP_NAME} status="offline" lastUpdated="4:12 pm" />;
}
