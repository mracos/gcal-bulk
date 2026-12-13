import test from 'node:test';
import assert from 'node:assert';
import {
  fullReadBody,
  moveDueOps,
  nextToken,
  parseTasks,
  syncBody,
  type PaTask,
} from '../utils/tasks-pa.ts';
import { localMidnightEpoch } from '../utils/dates.ts';

// Synthetic Sync response in the captured shape: three task changes (open,
// completed, deleted), one list-level change, then the new sync token.
const RESPONSE = [
  [
    [
      null,
      null,
      [
        'taskOpen00000001',
        [null, 'write the report', null, [2026, 11, 3]],
        ['1793978499', 399295000],
        '~default',
        null,
        null,
        null,
        [null, '3'],
        [[null, [2026, 11, 3], null, 'America/Sao_Paulo', null, ['1793674800']]],
      ],
    ],
    [
      null,
      null,
      ['taskDone00000002', [1, 'pay rent', null, [2026, 11, 1], ['1793978509', 0]], [], 'list2'],
    ],
    [null, null, ['taskGone00000003', [null, 'old idea', null, null, null, 1], [], '~default']],
    [null, null, null, ['~default', ['My tasks', null, 'user']]],
  ],
  null,
  [['1793978505', 277343000]],
];

const OPEN_TASK: PaTask = {
  id: 'taskOpen00000001',
  title: 'write the report',
  listId: '~default',
  due: '2026-11-03',
  open: true,
  version: [null, '3'],
};

test('parseTasks reads tasks and skips list-level changes', () => {
  assert.deepStrictEqual(parseTasks(RESPONSE), [
    OPEN_TASK,
    {
      id: 'taskDone00000002',
      title: 'pay rent',
      listId: 'list2',
      due: '2026-11-01',
      open: false,
      version: undefined,
    },
    {
      id: 'taskGone00000003',
      title: 'old idea',
      listId: '~default',
      due: undefined,
      open: false,
      version: undefined,
    },
  ]);
});

test('nextToken reads the token as numbers', () => {
  assert.deepStrictEqual(nextToken(RESPONSE), [1793978505, 277343000]);
  assert.strictEqual(nextToken([[]]), undefined);
});

test('syncBody wraps ops with the token, user and client build', () => {
  const body = syncBody(
    { userId: '100000000000000000001', buildLabel: 'calendar.web_20261106.05_p0' },
    [1793978505, 277343000],
    ['op'],
    'req0000000000001',
  );

  assert.deepStrictEqual(body, [
    [null, [[1793978505, 277343000], null, [[['op'], []]]]],
    null,
    [null, ['100000000000000000001']],
    null,
    [
      'req0000000000001',
      [null, 4, 'calendar.web_20261106.05_p0', 'prod-00-us.web', 3, 5, 2, null, 1],
    ],
    [],
  ]);
});

test('fullReadBody asks for everything, with no token', () => {
  const body = fullReadBody(
    { userId: '100000000000000000001', buildLabel: 'calendar.web_20261106.05_p0' },
    'req0000000000002',
  );

  // prettier-ignore
  assert.deepStrictEqual(body, [
    [
      [
        [null, []],
        [[]],
        [null, null, []],
        [null, null, null, []],
        [null, null, null, null, null, []],
        [null, null, null, null, [null, null, [null, 1, null, 1, 1, 1]]],
        [null, null, null, null, [null, null, [1, null, null, 1, 1, 1]]],
      ],
      [],
    ],
    null,
    [null, ['100000000000000000001']],
    null,
    ['req0000000000002', [null, 4, 'calendar.web_20261106.05_p0', 'prod-00-us.web', 3, 5, 2, null, 1]],
    [],
  ]);
});

test('moveDueOps sets the date and the scheduled slot at local midnight', () => {
  const ids = ['op00000000000001', 'op00000000000002'];
  const now: [number, number] = [1793978504, 760000000];

  const ops = moveDueOps(OPEN_TASK, '2026-11-10', 'America/Sao_Paulo', now, () => ids.shift()!);

  // 2026-11-10 00:00 in Sao Paulo (UTC-3) is 03:00Z.
  // prettier-ignore
  assert.deepStrictEqual(ops, [
    ['op00000000000001', 3, 'taskOpen00000001', [1], null, null,
      [[null, [2, 3, 19, 4]], [null, 'write the report', null, [2026, 11, 10]]],
      null, null, now,
      null, null, null, null, null, null, null, null, null, null, null, null, null, null, null,
      1, null, [null, '3']],
    ['op00000000000002', 3, 'taskOpen00000001', [1, 1], null, null, null, null, null, now, null,
      [[null, [1]], [[null, [2026, 11, 10], null, 'America/Sao_Paulo', null, [1794279600]]]],
      null, null, null, null, null, null, null, null, null, null, null, null, null,
      1, 1, [1]],
  ]);
});

test('localMidnightEpoch uses the offset in force at midnight, across DST', () => {
  // Reference values from `date -u -j -f`, not from this code.
  assert.strictEqual(localMidnightEpoch([2026, 11, 3], 'America/Sao_Paulo'), 1793674800);
  // US DST ends 2026-11-01 at 02:00, so midnight is still EDT (-4).
  assert.strictEqual(localMidnightEpoch([2026, 11, 1], 'America/New_York'), 1793505600);
  // US DST starts 2026-03-08 at 02:00, so midnight is still EST (-5).
  assert.strictEqual(localMidnightEpoch([2026, 3, 8], 'America/New_York'), 1772946000);
  assert.strictEqual(localMidnightEpoch([2026, 11, 3], 'UTC'), 1793664000);
});
