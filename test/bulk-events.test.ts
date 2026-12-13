import test from 'node:test';
import assert from 'node:assert';
import { applyPlan, planEvents, undoEvents, type Planned } from '../utils/bulk-events.ts';
import type { CalEvent } from '../utils/events.ts';

const SP = 'America/Sao_Paulo';
const CAL = 'me@example.com';

const event = (id: string, overrides: Partial<CalEvent> = {}): CalEvent => ({
  id,
  summary: `event ${id}`,
  start: { dateTime: '2026-11-10T09:00:00-03:00', timeZone: SP },
  end: { dateTime: '2026-11-10T10:00:00-03:00', timeZone: SP },
  organizer: { self: true },
  ...overrides,
});

function fakeClient(events: CalEvent[], failOn = new Set<string>()) {
  const writes: unknown[][] = [];
  const byId = new Map(events.map((e) => [e.id, e]));
  const write =
    (name: string) =>
    async (...args: unknown[]) => {
      if (failOn.has(args[1] as string)) throw new Error(`boom on ${args[1]}`);
      writes.push([name, ...args]);
    };
  return {
    writes,
    client: {
      getEvent: async (_cal: string, id: string) => byId.get(id)!,
      patchEvent: write('patch'),
      deleteEvent: write('delete'),
      moveEvent: write('move'),
    },
  };
}

const targets = (...ids: string[]) => ids.map((eventId) => ({ calendarId: CAL, eventId }));

test('plan reads each event and says what will happen to it', async () => {
  const theirs = event('b', { organizer: { email: 'boss@example.com' } });
  const { client } = fakeClient([event('a'), theirs]);

  const plan = await planEvents(client, targets('a', 'b'), { kind: 'shift', minutes: 60 }, SP);

  assert.deepStrictEqual(
    plan.map((p) => p.step.kind),
    ['patch', 'skip'],
  );
  assert.deepStrictEqual(plan[1]!.step, {
    kind: 'skip',
    reason: "not yours to edit (you're a guest)",
  });
});

test('apply patches, records the inverse, and keeps going past a failure', async () => {
  const { client, writes } = fakeClient([event('a'), event('b'), event('c')], new Set(['b']));
  const plan = await planEvents(
    client,
    targets('a', 'b', 'c'),
    { kind: 'fields', fields: { colorId: '5' } },
    SP,
  );

  const outcome = await applyPlan(client, plan, 'none');

  assert.deepStrictEqual(
    outcome.done.map((p) => p.target.eventId),
    ['a', 'c'],
  );
  assert.deepStrictEqual(
    outcome.failed.map((f) => [f.item.target.eventId, f.error]),
    [['b', 'boom on b']],
  );
  assert.deepStrictEqual(writes, [
    ['patch', CAL, 'a', { colorId: '5' }, 'none'],
    ['patch', CAL, 'c', { colorId: '5' }, 'none'],
  ]);
  assert.deepStrictEqual(
    outcome.undo.map((u) => (u.kind === 'patch' ? u.patch : u)),
    [{ colorId: null }, { colorId: null }],
  );
});

test('apply runs requests in parallel up to the limit and reports progress', async () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  let inFlight = 0;
  let peak = 0;
  const progress: string[] = [];
  const client = {
    patchEvent: async () => {},
    moveEvent: async () => {},
    deleteEvent: async () => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
    },
  };
  const plan: Planned[] = ids.map((eventId) => ({
    target: { calendarId: CAL, eventId },
    event: event(eventId),
    step: { kind: 'delete', forEveryone: true },
  }));

  const outcome = await applyPlan(client, plan, 'none', {
    concurrency: 3,
    onProgress: (finished, total) => progress.push(`${finished}/${total}`),
  });

  assert.strictEqual(peak, 3);
  assert.deepStrictEqual(progress, ['1/7', '2/7', '3/7', '4/7', '5/7', '6/7', '7/7']);
  assert.deepStrictEqual(
    outcome.done.map((p) => p.target.eventId),
    ids,
  );
});

test('delete says whether it cancels for everyone, and leaves nothing to undo', async () => {
  const theirs = event('b', { organizer: { email: 'boss@example.com' } });
  const { client, writes } = fakeClient([event('a'), theirs]);
  const plan = await planEvents(client, targets('a', 'b'), { kind: 'delete' }, SP);

  const outcome = await applyPlan(client, plan, 'all');

  assert.deepStrictEqual(
    plan.map((p) => p.step),
    [
      { kind: 'delete', forEveryone: true },
      { kind: 'delete', forEveryone: false },
    ],
  );
  assert.strictEqual(writes.length, 2);
  assert.deepStrictEqual(outcome.undo, []);
});

test('move to another calendar undoes by moving back', async () => {
  const { client, writes } = fakeClient([event('a')]);
  const plan = await planEvents(
    client,
    targets('a'),
    { kind: 'moveTo', calendarId: 'team@example.com' },
    SP,
  );
  const { undo } = await applyPlan(client, plan, 'none');

  await undoEvents(client, undo, 'none');

  assert.deepStrictEqual(writes, [
    ['move', CAL, 'a', 'team@example.com', 'none'],
    ['move', 'team@example.com', 'a', CAL, 'none'],
  ]);
});

test('undo puts patched fields back', async () => {
  const original = event('a', { summary: 'Standup' });
  const { client, writes } = fakeClient([original]);
  const plan: Planned[] = await planEvents(
    client,
    targets('a'),
    { kind: 'retitle', edit: { prefix: '[moved] ' } },
    SP,
  );
  const { undo } = await applyPlan(client, plan, 'none');

  const result = await undoEvents(client, undo, 'none');

  assert.deepStrictEqual(result, { restored: 1, failed: [] });
  assert.deepStrictEqual(writes.at(-1), ['patch', CAL, 'a', { summary: 'Standup' }, 'none']);
});
