import { afterEach, expect, it, vi } from 'vitest';
import { discover, retryMs, type Send } from './stream';

afterEach(() => { vi.useRealTimers(); });

it('retries a network failure but rules out a non-stream address until reload, even across mounts', async () => {
  vi.useFakeTimers();
  const send = vi.fn<Send>().mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValue(new Response('not a stream', { headers: { 'content-type': 'text/event-stream-extra' } }));
  const load = vi.fn();
  const close = discover(send, load);
  await vi.advanceTimersByTimeAsync(5 * retryMs);
  close();
  const again = discover(send, load);
  await vi.advanceTimersByTimeAsync(5 * retryMs);
  again();
  expect(load).not.toHaveBeenCalled();
  expect(send.mock.calls.map(([path]) => path)).toEqual(['/house/changes', '/house/changes']);
});
