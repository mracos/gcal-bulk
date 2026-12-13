import test from 'node:test';
import assert from 'node:assert';
import { tasksClient, type PageEnv } from '../utils/tasks-client.ts';

const BAD_KEY = 'AIzaFAKEfakeFAKEfakeFAKEfakeFAKEfake001';
const GOOD_KEY = 'AIzaFAKEfakeFAKEfakeFAKEfakeFAKEfake002';
const HTML = `{"CTox0e":"100000000000000000001"} calendar.web_20261106.05_p0 ${BAD_KEY} ${GOOD_KEY}`;

const FULL_READ_RESPONSE = [
  [[null, null, ['task1', [null, 'call the bank', null, [2026, 11, 3]], [], '~default']]],
  null,
  [['1794164008', 631612000]],
];

type Call = { key: string; body: unknown; auth: string };

function fakeEnv(overrides: Partial<PageEnv> = {}) {
  const calls: Call[] = [];
  const env: PageEnv = {
    html: HTML,
    cookie: () => 'NID=1; SAPISID=abc/DEF-123',
    origin: 'https://calendar.google.com',
    nowMs: () => 1700000000_000,
    newId: () => 'req0000000000001',
    fetch: async (_url, init) => {
      const headers = init!.headers as Record<string, string>;
      const key = headers['X-Goog-Api-Key']!;
      calls.push({ key, body: JSON.parse(init!.body as string), auth: headers.Authorization! });
      return key === GOOD_KEY
        ? new Response(JSON.stringify(FULL_READ_RESPONSE))
        : new Response('[7,"blocked"]', { status: 403 });
    },
    ...overrides,
  };
  return { env, calls };
}

test('the first read finds the working key, later calls reuse it', async () => {
  const { env, calls } = fakeEnv();
  const client = tasksClient(env);

  const snapshot = await client.readAll();
  await client.apply(snapshot.token, ['op']);

  assert.deepStrictEqual(
    calls.map((c) => c.key),
    [BAD_KEY, GOOD_KEY, GOOD_KEY],
  );
  assert.deepStrictEqual(snapshot.token, [1794164008, 631612000]);
  assert.deepStrictEqual(
    snapshot.tasks.map((t) => [t.id, t.due]),
    [['task1', '2026-11-03']],
  );
  assert.match(calls[0]!.auth, /^SAPISIDHASH 1700000000_[0-9a-f]{40}$/);
});

test('apply sends the ops on top of the snapshot token', async () => {
  const { env, calls } = fakeEnv();
  const client = tasksClient(env);
  const { token } = await client.readAll();

  await client.apply(token, ['op1', 'op2']);

  const body = calls.at(-1)!.body as unknown[];
  assert.deepStrictEqual(body[0], [null, [[1794164008, 631612000], null, [[['op1', 'op2'], []]]]]);
});

// The page key is gone, leaving one bad key plus the embed key.
test('a read no key can make says why', async () => {
  const { env } = fakeEnv({ html: HTML.replace(GOOD_KEY, '') });

  await assert.rejects(tasksClient(env).readAll(), new RegExp(`None of the 2 API keys.*last: 403`));
});

test('no Google session in the tab is an explicit error', async () => {
  const { env } = fakeEnv({ cookie: () => 'NID=1' });

  await assert.rejects(tasksClient(env).readAll(), /Not signed in to Google/);
});
