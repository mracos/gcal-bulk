import test from 'node:test';
import assert from 'node:assert';
import { applyMoves, previewSelected, reverse, type TasksPort } from '../utils/push-tasks.ts';
import type { PaTask, SyncToken } from '../utils/tasks-pa.ts';

const TOKEN: SyncToken = [1794164008, 631612000];

const task = (id: string, due: string | undefined, open = true): PaTask => ({
  id,
  title: `title ${id}`,
  listId: '~default',
  due,
  open,
  version: [null, '1'],
});

function fakeClient(tasks: PaTask[]) {
  const applied: { since: SyncToken; ops: unknown[] }[] = [];
  const client: TasksPort = {
    readAll: async () => ({ tasks, token: TOKEN }),
    apply: async (since, ops) => {
      applied.push({ since, ops });
    },
  };
  return { client, applied };
}

test('apply sends two ops per task in one sync, on the fresh token', async () => {
  const { client, applied } = fakeClient([task('a', '2026-11-05'), task('b', '2026-11-06')]);
  const moves = [
    { id: 'a', title: 'title a', from: '2026-11-05', to: '2026-11-12' },
    { id: 'b', title: 'title b', from: '2026-11-06', to: '2026-11-13' },
  ];

  const result = await applyMoves(client, moves, 'America/Sao_Paulo', 1794164010_500, () => 'op');

  assert.deepStrictEqual(
    result.moved.map((m) => m.id),
    ['a', 'b'],
  );
  assert.strictEqual(applied.length, 1);
  assert.deepStrictEqual(applied[0]!.since, TOKEN);
  assert.strictEqual(applied[0]!.ops.length, 4);
});

test('tasks changed since the preview are skipped, not overwritten', async () => {
  const preview = [
    { id: 'done', title: 't', from: '2026-11-05', to: '2026-11-12' },
    { id: 'redated', title: 't', from: '2026-11-05', to: '2026-11-12' },
    { id: 'deleted', title: 't', from: '2026-11-05', to: '2026-11-12' },
  ];
  const { client, applied } = fakeClient([
    task('done', '2026-11-05', false),
    task('redated', '2026-11-07'),
  ]);

  const result = await applyMoves(client, preview, 'UTC', 0, () => 'op');

  assert.deepStrictEqual(result, { moved: [], skipped: preview });
  assert.strictEqual(applied.length, 0);
});

test('selected tasks move a week after their own date, or to one date', async () => {
  const { client } = fakeClient([
    task('a', '2026-11-05'),
    task('b', '2026-11-20'),
    task('done', '2026-11-05', false),
    task('undated', undefined),
  ]);
  const ids = ['a', 'b', 'done', 'undated', 'gone'];

  const nextWeek = await previewSelected(client, ids, { kind: 'nextWeek' });
  const toDate = await previewSelected(client, ['a', 'b'], { kind: 'date', date: '2026-11-20' });

  assert.deepStrictEqual(nextWeek, {
    moves: [
      { id: 'a', title: 'title a', from: '2026-11-05', to: '2026-11-12' },
      { id: 'b', title: 'title b', from: '2026-11-20', to: '2026-11-27' },
    ],
    skipped: [
      { title: 'title done', reason: 'already done' },
      { title: 'title undated', reason: 'has no date' },
      { title: 'gone', reason: 'not found' },
    ],
  });
  assert.deepStrictEqual(toDate, {
    moves: [{ id: 'a', title: 'title a', from: '2026-11-05', to: '2026-11-20' }],
    skipped: [{ title: 'title b', reason: 'already on that date' }],
  });
});

test('undo is the same moves reversed', () => {
  assert.deepStrictEqual(reverse([{ id: 'a', title: 't', from: '2026-11-05', to: '2026-11-12' }]), [
    { id: 'a', title: 't', from: '2026-11-12', to: '2026-11-05' },
  ]);
});
