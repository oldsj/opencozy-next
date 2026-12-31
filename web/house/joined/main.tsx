import { createRoot } from 'react-dom/client';
import { PageHeader } from '@app/design';
import './wall.css';
import { loadStill } from '../src/Cameras';
import { browserPad } from '../src/client';
import { Home } from '../src/Home';
import { HouseProvider } from '../src/house';

const root = document.getElementById('root');
if (!root) throw new Error('Missing page');

createRoot(root).render(
  <HouseProvider pad={browserPad} loadPicture={loadStill}>
    <PageHeader title="Home" />
    <Home wall />
  </HouseProvider>,
);
