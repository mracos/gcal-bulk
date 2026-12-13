// Codec for Google's internal Tasks sync API (tasks-pa), the one Calendar's
// Tasks panel uses. JSPB: positional arrays, no field names. The shapes and
// null padding mirror captured web-client traffic; see the Tasks section of
// docs/adrs/0001-api-first-bulk-actions.md.

import { fromYMD, localMidnightEpoch, toYMD, type YMD } from './dates.ts';

export const SYNC_URL =
  'https://tasks-pa.clients6.google.com/$rpc/google.internal.tasks.v1.TasksApiService/Sync';

export type SyncToken = [seconds: number, nanos: number];

export type PaTask = {
  id: string;
  title: string;
  listId: string;
  due?: string; // YYYY-MM-DD
  open: boolean;
  // Opaque optimistic-lock version, echoed back on every edit.
  version: unknown;
};

export type SyncSession = { userId: string; buildLabel: string };

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// Request and op ids: 16 random base64url characters, like the web client's.
export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => ID_ALPHABET[b & 63]).join('');
}

const dig = (value: unknown, ...path: number[]): unknown =>
  path.reduce<unknown>((v, i) => (Array.isArray(v) ? v[i] : undefined), value);

const isYMD = (v: unknown): v is YMD =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number');

function envelope(session: SyncSession, request: unknown[], requestId: string): unknown[] {
  const client = [null, 4, session.buildLabel, 'prod-00-us.web', 3, 5, 2, null, 1];
  return [request, null, [null, [session.userId]], null, [requestId, client], []];
}

// Changes since a token, applying ops (none for a plain delta read).
export function syncBody(
  session: SyncSession,
  since: SyncToken,
  ops: unknown[],
  requestId: string,
): unknown[] {
  return envelope(session, [null, [since, null, [[ops, []]]]], requestId);
}

// The tokenless read the web client makes on a cold start: every list and
// task, completed ones included, plus a token for later deltas. The last two
// entries read as open/completed filters.
// prettier-ignore
const FULL_READ_QUERY = [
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
];

export function fullReadBody(session: SyncSession, requestId: string): unknown[] {
  return envelope(session, FULL_READ_QUERY, requestId);
}

export function nextToken(response: unknown): SyncToken | undefined {
  const token = dig(response, 2, 0);
  if (!Array.isArray(token)) return undefined;
  return [Number(token[0]), Number(token[1])];
}

// Tasks changed since the request's token. List-level changes (ordering,
// renames) sit in the same array without a task entity and are skipped.
export function parseTasks(response: unknown): PaTask[] {
  const changes = dig(response, 0);
  if (!Array.isArray(changes)) return [];

  return changes.flatMap((change) => {
    const entity = dig(change, 2);
    if (!Array.isArray(entity) || typeof entity[0] !== 'string') return [];
    const fields = entity[1];
    if (!Array.isArray(fields)) return [];

    const completed = fields[0] === 1;
    const deleted = fields[5] === 1;
    return [
      {
        id: entity[0],
        title: typeof fields[1] === 'string' ? fields[1] : '',
        listId: typeof entity[3] === 'string' ? entity[3] : '',
        due: isYMD(fields[3]) ? fromYMD(fields[3]) : undefined,
        open: !completed && !deleted,
        version: entity[7],
      },
    ];
  });
}

// A due-date change is two ops: the task's fields, and its scheduled slot on
// the calendar (the date again, as local midnight in the user's zone).
export function moveDueOps(
  task: PaTask,
  dueDate: string,
  timeZone: string,
  now: SyncToken,
  newOpId: () => string,
): unknown[] {
  const date = toYMD(dueDate);
  const midnight = localMidnightEpoch(date, timeZone);
  const nulls = (n: number) => Array<null>(n).fill(null);

  return [
    [
      newOpId(),
      3,
      task.id,
      [1],
      null,
      null,
      [
        [null, [2, 3, 19, 4]],
        [null, task.title, null, date],
      ],
      null,
      null,
      now,
      ...nulls(15),
      1,
      null,
      task.version,
    ],
    [
      newOpId(),
      3,
      task.id,
      [1, 1],
      null,
      null,
      null,
      null,
      null,
      now,
      null,
      [[null, [1]], [[null, date, null, timeZone, null, [midnight]]]],
      ...nulls(13),
      1,
      1,
      [1],
    ],
  ];
}
