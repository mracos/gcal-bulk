import { pickKey, sessionHeaders } from './session.ts';
import type { CalEvent, EventPatch } from './events.ts';

// The public Calendar v3 API, on the host Google's own web client uses, so it
// accepts this tab's session. Paths and bodies follow the public reference.
const API = 'https://clients6.google.com/calendar/v3';

export type SendUpdates = 'all' | 'none';

export type CalendarEnv = {
  cookie: () => string;
  origin: string;
  fetch: typeof fetch;
  nowMs: () => number;
  keyCandidates: string[];
  // Injected so tests don't wait out real backoffs.
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

// Google answers a burst with 403 or 429 "rateLimitExceeded" and asks for
// exponential backoff: wait 2^n s plus up to 1 s of jitter, then retry
// (https://developers.google.com/calendar/api/guides/errors).
const MAX_RETRIES = 4;
const MAX_BACKOFF_MS = 16_000;

const rateLimited = (status: number, text: string) =>
  status === 429 || (status === 403 && /rateLimitExceeded|userRateLimitExceeded/.test(text));

type Call = {
  method: 'GET' | 'PATCH' | 'DELETE' | 'POST';
  path: string;
  query?: Record<string, string>;
  body?: unknown;
};

// 400 "API key not valid" and 403 "method blocked" are how Google refuses a
// key; anything else, a rate limit included, means the key got through.
const keyRefused = (status: number, text: string) =>
  status === 400 || (status === 403 && !rateLimited(status, text));

export function calendarClient(env: CalendarEnv) {
  let key: string | undefined;
  const sleep = env.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const random = env.random ?? Math.random;

  async function attempt(apiKey: string, { method, path, query, body }: Call) {
    const params = new URLSearchParams({ ...query, key: apiKey });
    return env.fetch(`${API}${path}?${params}`, {
      method,
      credentials: 'include',
      headers: {
        ...(await sessionHeaders(env.cookie(), env.origin, env.nowMs())),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }

  // One call, retried with backoff while Google says to slow down. The last
  // answer comes back as is, so callers still see the rate limit if it lasts.
  async function request(apiKey: string, call: Call): Promise<Response> {
    for (let retry = 0; ; retry++) {
      const res = await attempt(apiKey, call);
      if (res.ok || retry === MAX_RETRIES) return res;
      const text = await res.text();
      if (!rateLimited(res.status, text)) return new Response(text, { status: res.status });
      await sleep(Math.min(2 ** retry * 1000 + random() * 1000, MAX_BACKOFF_MS));
    }
  }

  async function firstRequest(call: Call): Promise<Response> {
    if (call.method !== 'GET') throw new Error('The first Calendar call must be a read');
    let response: Response | undefined;
    let lastRefusal = '';
    try {
      key = await pickKey(env.keyCandidates, async (candidate) => {
        const res = await request(candidate, call);
        const text = res.ok ? '' : await res.clone().text();
        if (keyRefused(res.status, text)) {
          lastRefusal = `${res.status}: ${text.slice(0, 200)}`;
          return false;
        }
        response = res;
        return true;
      });
    } catch (err) {
      throw new Error(`${(err as Error).message} (last: ${lastRefusal})`, { cause: err });
    }
    return response!;
  }

  async function send<T>(call: Call): Promise<T | undefined> {
    const res = key ? await request(key, call) : await firstRequest(call);
    if (!res.ok) {
      const text = (await res.text()).slice(0, 200);
      throw new Error(`Calendar ${call.method} ${call.path} -> ${res.status}: ${text}`);
    }
    return res.status === 204 ? undefined : ((await res.json()) as T);
  }

  const eventPath = (calendarId: string, eventId: string) =>
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;

  return {
    async getEvent(calendarId: string, eventId: string): Promise<CalEvent> {
      return (await send<CalEvent>({ method: 'GET', path: eventPath(calendarId, eventId) }))!;
    },

    async patchEvent(
      calendarId: string,
      eventId: string,
      patch: EventPatch | Record<string, unknown>,
      sendUpdates: SendUpdates,
    ): Promise<void> {
      await send({
        method: 'PATCH',
        path: eventPath(calendarId, eventId),
        query: { sendUpdates },
        body: patch,
      });
    },

    async deleteEvent(calendarId: string, eventId: string, sendUpdates: SendUpdates) {
      await send({
        method: 'DELETE',
        path: eventPath(calendarId, eventId),
        query: { sendUpdates },
      });
    },

    // Moves the event to another calendar; the event keeps its id.
    async moveEvent(
      calendarId: string,
      eventId: string,
      destination: string,
      sendUpdates: SendUpdates,
    ) {
      await send({
        method: 'POST',
        path: `${eventPath(calendarId, eventId)}/move`,
        query: { destination, sendUpdates },
      });
    },
  };
}

export type CalendarClient = ReturnType<typeof calendarClient>;
