// The click-through's stand-in for the server: answers the app's API calls in the page. Every
// answer is typed from the contract (schema.gen.ts), so a change there fails the build here.
import type { components, paths } from '../src/api/schema.gen';

type Verb = 'get' | 'post' | 'put' | 'patch' | 'delete';
type VerbsOf<P extends keyof paths> = { [M in Verb]: paths[P] extends Record<M, { responses: unknown }> ? M : never }[Verb];
type Json<R> = R extends { content: { 'application/json': infer B } } ? B : undefined;
type Answer<O> = O extends { responses: infer R } ? { [S in keyof R & number]: { status: S; body: Json<R[S]> } }[keyof R & number] : never;
type Call<O> = {
  path: O extends { parameters: { path: infer P } } ? P : undefined;
  query: O extends { parameters: { query?: infer Q } } ? Partial<Q> : undefined;
  body: O extends { requestBody: { content: { 'application/json': infer B } } } ? B : undefined;
};
type ErrorBody = components['schemas']['Error'];
type Result<T> = T | Promise<T>;

interface Route {
  method: string;
  pattern: RegExp;
  params: string[];
  handle: (call: { path: unknown; query: unknown; body: unknown }) => Result<{ status: number; body: unknown }>;
}
const routes: Route[] = [];

/** Answers one operation of the contract. */
export function on<P extends keyof paths, M extends VerbsOf<P>>(method: M, path: P, handle: (call: Call<paths[P][M]>) => Result<Answer<paths[P][M]>>) {
  const params = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '');
  routes.push({
    method: method.toUpperCase(),
    pattern: new RegExp(`^/api${path.replace(/\{\w+\}/g, '([^/]+)')}$`),
    params,
    handle: handle as Route['handle'],
  });
  // `/tvs/history` before `/tvs/{tvId}`.
  routes.sort((a, b) => a.params.length - b.params.length);
}

export const ok = <B>(body: B) => ({ status: 200 as const, body });
export const created = <B>(body: B) => ({ status: 201 as const, body });
export const gone = () => ({ status: 204 as const, body: undefined });
export const refuse = <S extends number>(status: S, code: string, message: string) => ({ status, body: { error: { code, message } } satisfies ErrorBody });

/** Thrown when an ID isn't there; answered as the contract's 404. */
class NotFound extends Error {}
export function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new NotFound();
  return value;
}

async function answer(method: string, url: URL, body: unknown): Promise<{ status: number; body: unknown }> {
  for (const r of routes) {
    const m = r.method === method ? r.pattern.exec(url.pathname) : null;
    if (!m) continue;
    try {
      return await r.handle({
        path: Object.fromEntries(r.params.map((name, i) => [name, decodeURIComponent(m[i + 1] ?? '')])),
        query: Object.fromEntries(url.searchParams),
        body,
      });
    } catch (e) {
      if (e instanceof NotFound) return refuse(404, 'not_found', 'That isn’t there any more.');
      throw e;
    }
  }
  return refuse(501, 'not_in_demo', 'This part isn’t in the click-through yet.');
}

/** The screen in the window has no internet; the others still do, like phones away from home. */
let offline = false;
export const setOffline = (is: boolean) => { offline = is; };

/** Takes the place of the browser's fetch, which src/api/client.ts looks up on every call. */
export async function demoFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (offline) throw new TypeError('Failed to fetch');
  const req = new Request(input, init);
  const text = await req.text();
  await new Promise((done) => setTimeout(done, 120)); // long enough to see "saving"
  const { status, body } = await answer(req.method, new URL(req.url), text ? JSON.parse(text) : undefined);
  return body === undefined ? new Response(null, { status }) : Response.json(body, { status });
}

/** Takes the place of the wall's live updates: with every pong, "something may have changed". */
export class DemoSocket {
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  constructor() {
    setTimeout(() => this.onopen?.());
  }
  send() {
    if (offline) return;
    for (const data of ['pong', '{"topic":"resync"}']) setTimeout(() => this.onmessage?.({ data }));
  }
  close() {
    this.onopen = this.onmessage = null;
  }
}
