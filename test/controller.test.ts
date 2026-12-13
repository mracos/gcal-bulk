import test from 'node:test';
import assert from 'node:assert';
import { createController, noteFor, type ControllerDeps } from '../utils/ui/controller.ts';
import type { CalEvent } from '../utils/events.ts';
import type { GridItem } from '../utils/grid.ts';
import type { PaTask } from '../utils/tasks-pa.ts';

const SP = 'America/Sao_Paulo';

const mine = (id: string): CalEvent => ({
  id,
  summary: `event ${id}`,
  start: { dateTime: '2026-11-10T09:00:00-03:00', timeZone: SP },
  end: { dateTime: '2026-11-10T10:00:00-03:00', timeZone: SP },
  organizer: { self: true },
});

// failOnce: event ids whose first patch fails, like a rate-limited request.
function deps(
  selection: GridItem[],
  events: CalEvent[] = [],
  tasks: PaTask[] = [],
  failOnce = new Set<string>(),
) {
  const patches: unknown[] = [];
  const syncs: unknown[][] = [];
  let cleared = 0;
  const busy: string[] = [];
  const tints: (string | undefined)[] = [];
  const d: ControllerDeps = {
    calendar: () => ({
      getEvent: async (_c, id) => events.find((e) => e.id === id)!,
      patchEvent: async (...args) => {
        if (failOnce.delete(args[1])) throw new Error('403 rateLimitExceeded');
        patches.push(args);
      },
      deleteEvent: async () => {},
      moveEvent: async () => {},
    }),
    tasks: () => ({
      readAll: async () => ({ tasks, token: [1, 0] }),
      apply: async (_since, ops) => {
        syncs.push(ops);
      },
    }),
    selection: () => selection,
    clearSelection: () => {
      cleared++;
    },
    selectAll: () => {},
    markBusy: (matches, on) => {
      for (const item of selection) {
        if (!matches(item)) continue;
        const id = item.kind === 'event' ? item.eventId : item.taskId;
        busy.push(`${on ? '+' : '-'}${id}`);
      }
    },
    tint: (color) => {
      tints.push(color);
    },
    timeZone: () => SP,
    nowMs: () => 0,
    newId: () => 'op',
  };
  return { d, patches, syncs, busy, tints, cleared: () => cleared };
}

const ev = (eventId: string): GridItem => ({
  kind: 'event',
  eventId,
  calendarId: 'me@example.com',
});

test('events: preview shows new times, apply writes, undo restores', async () => {
  const { d, patches } = deps([ev('a'), ev('b')], [mine('a'), mine('b')]);
  const c = createController(d);

  const view = await c.preview('events', 'shift', '60');
  const done = await c.apply(false, () => {});
  const undone = await c.undo(false);

  assert.strictEqual(view.summary, '2 events will change');
  assert.deepStrictEqual(view.items[0], { title: 'event a', note: '-> 11-10 10:00' });
  assert.deepStrictEqual(done, { summary: 'Done: 2 events.', canUndo: true, retry: 0 });
  assert.strictEqual(undone, 'Put back 2 events.');
  assert.strictEqual(patches.length, 4);
  assert.strictEqual((patches[0] as unknown[])[3], 'none');
});

test('applied blocks dim at once; only deleted ones stay dim', async () => {
  const { d, busy } = deps([ev('a'), ev('b')], [mine('a'), mine('b')]);
  const progress: string[] = [];
  const c = createController(d);

  await c.preview('events', 'delete', '');
  await c.apply(false, (f, t) => progress.push(`${f}/${t}`));

  assert.deepStrictEqual(busy, ['+a', '+b']);
  assert.deepStrictEqual(progress, ['1/2', '2/2']);
});

test('after a patch, dimmed blocks get their normal look back', async () => {
  const { d, busy } = deps([ev('a')], [mine('a')]);
  const c = createController(d);

  await c.preview('events', 'color', '5');
  await c.apply(false, () => {});

  assert.deepStrictEqual(busy, ['+a', '-a']);
});

test('picking a color tints the events until it is applied or left', async () => {
  const { d, tints } = deps([ev('a')], [mine('a')]);
  const c = createController(d);

  c.inputChanged('events', 'color', '');
  c.inputChanged('events', 'color', '11');
  c.inputChanged('events', 'shift', '60');
  c.inputChanged('events', 'color', '5');
  await c.preview('events', 'color', '5');
  await c.apply(false, () => {});

  assert.deepStrictEqual(tints, [undefined, '#d50000', undefined, '#f6bf26', undefined]);
});

test('retry sends only the failed events, and undo covers the whole batch', async () => {
  const { d, patches } = deps(
    [ev('a'), ev('b'), ev('c')],
    [mine('a'), mine('b'), mine('c')],
    [],
    new Set(['b']),
  );
  const c = createController(d);
  await c.preview('events', 'color', '5');

  const first = await c.apply(false, () => {});
  const second = await c.retry(false, () => {});
  const undone = await c.undo(false);

  assert.deepStrictEqual(first, {
    summary: 'Done: 2 events. 1 failed: 403 rateLimitExceeded',
    canUndo: true,
    retry: 1,
  });
  assert.deepStrictEqual(second, { summary: 'Done: 1 event.', canUndo: true, retry: 0 });
  assert.deepStrictEqual(
    patches.slice(0, 3).map((p) => (p as unknown[])[1]),
    ['a', 'c', 'b'],
  );
  assert.strictEqual(undone, 'Put back 3 events.');
  await assert.rejects(
    c.retry(false, () => {}),
    /Nothing to retry/,
  );
});

test('delete warns it cannot be undone here', async () => {
  const { d } = deps([ev('a')], [mine('a')]);

  const view = await createController(d).preview('events', 'delete', '');

  assert.match(view.warning!, /can't be undone/);
  assert.deepStrictEqual(view.items, [{ title: 'event a', note: 'cancels it for everyone' }]);
});

test('tasks: only the selected tasks move', async () => {
  const task = (id: string, due: string): PaTask => ({
    id,
    title: id,
    listId: '~default',
    due,
    open: true,
    version: [null, '1'],
  });
  const { d, syncs } = deps(
    [{ kind: 'task', taskId: 't1' }, ev('a')],
    [mine('a')],
    [task('t1', '2026-11-05'), task('t2', '2026-11-05')],
  );
  const c = createController(d);

  const view = await c.preview('tasks', 'nextWeek', '');
  const done = await c.apply(false, () => {});

  assert.deepStrictEqual(view.items, [{ title: 't1', note: '2026-11-05 -> 2026-11-12' }]);
  assert.deepStrictEqual(done, { summary: 'Moved 1 task.', canUndo: true, retry: 0 });
  assert.strictEqual(syncs[0]!.length, 2);
});

test('apply without a preview, or undo with nothing done, says so', async () => {
  const c = createController(deps([]).d);

  await assert.rejects(
    c.apply(false, () => {}),
    /Nothing previewed/,
  );
  await assert.rejects(c.undo(false), /Nothing to undo/);
});

test('notes for each step', () => {
  assert.strictEqual(noteFor({ kind: 'skip', reason: 'x' }), 'skipped: x');
  assert.strictEqual(
    noteFor({ kind: 'delete', forEveryone: false }),
    'removes it from your calendar',
  );
  assert.strictEqual(noteFor({ kind: 'moveTo', calendarId: 'team@x.com' }), '-> team@x.com');
  assert.strictEqual(
    noteFor({ kind: 'patch', patch: { start: { date: '2026-11-11' } } }),
    '-> 2026-11-11',
  );
  assert.strictEqual(noteFor({ kind: 'patch', patch: { colorId: '5' } }), 'will change');
});
