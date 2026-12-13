import { pickKey, readPageContext, sessionHeaders } from './session.ts';
import {
  SYNC_URL,
  fullReadBody,
  nextToken,
  parseTasks,
  syncBody,
  type PaTask,
  type SyncToken,
} from './tasks-pa.ts';

// What the client needs from the calendar.google.com tab it runs in.
export type PageEnv = {
  html: string;
  cookie: () => string; // read per call: Google rotates it
  origin: string;
  fetch: typeof fetch;
  nowMs: () => number;
  newId: () => string;
};

export type Snapshot = { tasks: PaTask[]; token: SyncToken };

export function tasksClient(env: PageEnv) {
  const page = readPageContext(env.html);
  let key: string | undefined;

  async function post(body: unknown[], apiKey: string): Promise<Response> {
    return env.fetch(SYNC_URL, {
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify(body),
      headers: {
        ...(await sessionHeaders(env.cookie(), env.origin, env.nowMs())),
        'X-Goog-Api-Key': apiKey,
        'X-User-Agent': 'grpc-web-javascript/0.1',
        'Content-Type': 'application/json+protobuf',
      },
    });
  }

  async function send(body: unknown[], apiKey: string): Promise<unknown> {
    const res = await post(body, apiKey);
    if (!res.ok) throw new Error(`Tasks sync ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res.json();
  }

  // The first full read doubles as the key probe: it is read-only, so trying
  // it with keys the API rejects is harmless.
  async function firstRead(body: unknown[]): Promise<unknown> {
    let response: unknown;
    let lastFailure = '';
    try {
      key = await pickKey(page.keyCandidates, async (candidate) => {
        const res = await post(body, candidate);
        if (!res.ok) {
          lastFailure = `${res.status}: ${(await res.text()).slice(0, 200)}`;
          return false;
        }
        response = await res.json();
        return true;
      });
    } catch (err) {
      throw new Error(`${(err as Error).message} (last: ${lastFailure})`, { cause: err });
    }
    return response;
  }

  return {
    async readAll(): Promise<Snapshot> {
      const body = fullReadBody(page, env.newId());
      const response = key ? await send(body, key) : await firstRead(body);
      const token = nextToken(response);
      if (!token) throw new Error('Tasks full read returned no sync token');
      return { tasks: parseTasks(response), token };
    },

    async apply(since: SyncToken, ops: unknown[]): Promise<void> {
      if (!key) throw new Error('readAll must run before apply');
      await send(syncBody(page, since, ops, env.newId()), key);
    },
  };
}
