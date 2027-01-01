import { useLocalHome } from '../local-home';

export function useHouse() {
  const state = useLocalHome();
  if (!state) throw new Error('Home needs a house');
  return state;
}

export function time(iso: string) {
  const when = new Date(iso);
  return when.toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit',
    ...(when.toDateString() !== new Date().toDateString() && { weekday: 'short' }),
  });
}

export function unreachable(since: string | null) {
  return since ? 'No word from the house since ' + time(since) : 'Checking the house…';
}
