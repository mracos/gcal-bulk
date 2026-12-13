import test from 'node:test';
import assert from 'node:assert';
import { calendarClient, type CalendarEnv } from '../utils/calendar-client.ts';

const BAD_KEY = 'AIzaFAKEfakeFAKEfakeFAKEfakeFAKEfake001';
const GOOD_KEY = 'AIzaFAKEfakeFAKEfakeFAKEfakeFAKEfake002';

type Seen = { method: string; url: URL; body?: unknown; headers: Record<string, string> };

function fakeEnv(reply: (seen: Seen) => Response, overrides: Partial<CalendarEnv> = {}) {
  const calls: Seen[] = [];
  const env: CalendarEnv = {
    cookie: () => 'SAPISID=abc/DEF-123',
    origin: 'https://calendar.google.com',
    nowMs: () => 1700000000_000,
    keyCandidates: [BAD_KEY, GOOD_KEY],
    fetch: async (input, init) => {
      const seen: Seen = {
        method: init!.method!,
        url: new URL(String(input)),
        body: init!.body ? JSON.parse(init!.body as string) : undefined,
        headers: init!.headers as Record<string, string>,
      };
      calls.push(seen);
      if (seen.url.searchParams.get('key') === BAD_KEY) {
        return new Response('{"error":{"message":"blocked"}}', { status: 403 });
      }
      return reply(seen);
    },
    ...overrides,
  };
  return { env, calls };
}

const EVENT = { id: 'ev1', start: {}, end: {} };

test('the first read picks the key, writes reuse it with sendUpdates', async () => {
  const { env, calls } = fakeEnv((seen) =>
    seen.method === 'GET' ? Response.json(EVENT) : new Response(null, { status: 204 }),
  );
  const client = calendarClient(env);

  const event = await client.getEvent('me@example.com', 'ev1');
  await client.patchEvent('me@example.com', 'ev1', { summary: 'x' }, 'none');

  assert.deepStrictEqual(event, EVENT);
  assert.deepStrictEqual(
    calls.map((c) => [c.method, c.url.searchParams.get('key')]),
    [
      ['GET', BAD_KEY],
      ['GET', GOOD_KEY],
      ['PATCH', GOOD_KEY],
    ],
  );
  const patch = calls[2]!;
  assert.strictEqual(patch.url.pathname, '/calendar/v3/calendars/me%40example.com/events/ev1');
  assert.strictEqual(patch.url.searchParams.get('sendUpdates'), 'none');
  assert.deepStrictEqual(patch.body, { summary: 'x' });
  assert.match(patch.headers.Authorization!, /^SAPISIDHASH 1700000000_/);
});

test('a 404 on the first read is the event, not the key', async () => {
  const { env, calls } = fakeEnv(() => new Response('{"error":"not found"}', { status: 404 }));

  await assert.rejects(calendarClient(env).getEvent('me@example.com', 'gone'), /-> 404/);
  assert.strictEqual(calls.length, 2);
});

test('move posts to the move endpoint with the destination', async () => {
  const { env, calls } = fakeEnv((seen) =>
    seen.method === 'GET' ? Response.json(EVENT) : Response.json(EVENT),
  );
  const client = calendarClient(env);
  await client.getEvent('me@example.com', 'ev1');

  await client.moveEvent('me@example.com', 'ev1', 'team@example.com', 'all');

  const move = calls.at(-1)!;
  assert.strictEqual(move.method, 'POST');
  assert.strictEqual(move.url.pathname, '/calendar/v3/calendars/me%40example.com/events/ev1/move');
  assert.strictEqual(move.url.searchParams.get('destination'), 'team@example.com');
  assert.strictEqual(move.url.searchParams.get('sendUpdates'), 'all');
});

const RATE_LIMITED = () =>
  new Response(
    '{"error":{"errors":[{"domain":"usageLimits","reason":"rateLimitExceeded"}],"code":403}}',
    { status: 403 },
  );

// A client already past its first read, whose writes answer per `writes`.
async function readyClient(writes: (() => Response)[]) {
  const waits: number[] = [];
  const { env, calls } = fakeEnv(
    (seen) => (seen.method === 'GET' ? Response.json(EVENT) : writes.shift()!()),
    {
      sleep: async (ms) => {
        waits.push(ms);
      },
      random: () => 0.5,
    },
  );
  const client = calendarClient(env);
  await client.getEvent('me@example.com', 'ev1');
  return { client, calls, waits };
}

test('a rate limit is retried with exponential backoff until it goes through', async () => {
  const ok = () => new Response(null, { status: 204 });
  const { client, calls, waits } = await readyClient([RATE_LIMITED, RATE_LIMITED, ok]);

  await client.patchEvent('me@example.com', 'ev1', { colorId: '5' }, 'none');

  assert.deepStrictEqual(waits, [1500, 2500]);
  assert.strictEqual(calls.filter((c) => c.method === 'PATCH').length, 3);
});

test("a rate limit that lasts gives up after the retries, with Google's answer", async () => {
  const { client, waits } = await readyClient(Array(10).fill(RATE_LIMITED));

  await assert.rejects(
    client.patchEvent('me@example.com', 'ev1', { colorId: '5' }, 'none'),
    /-> 403: .*rateLimitExceeded/,
  );
  assert.deepStrictEqual(waits, [1500, 2500, 4500, 8500]);
});

test('other errors are not retried', async () => {
  const { client, waits } = await readyClient([() => new Response('nope', { status: 404 })]);

  await assert.rejects(client.deleteEvent('me@example.com', 'ev1', 'none'), /-> 404: nope/);
  assert.deepStrictEqual(waits, []);
});

test('a rate limit on the first read is waited out, not taken for a bad key', async () => {
  const replies = [RATE_LIMITED, () => Response.json(EVENT)];
  const { env, calls } = fakeEnv(() => replies.shift()!(), {
    keyCandidates: [GOOD_KEY],
    sleep: async () => {},
  });

  const event = await calendarClient(env).getEvent('me@example.com', 'ev1');

  assert.deepStrictEqual(event, EVENT);
  assert.strictEqual(calls.length, 2);
});

test('a write before any read is refused', async () => {
  const { env } = fakeEnv(() => Response.json(EVENT));

  await assert.rejects(
    calendarClient(env).deleteEvent('me@example.com', 'ev1', 'none'),
    /first Calendar call must be a read/,
  );
});
