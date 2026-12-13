import test from 'node:test';
import assert from 'node:assert';
import { parseGridId } from '../utils/grid.ts';

// base64url without padding, as Calendar writes it.
const encode = (s: string) =>
  Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

test('event blocks decode to event id and calendar', () => {
  const attr = encode('abc123def456ghi789jkl0mnop me@example.com');

  assert.deepStrictEqual(parseGridId(attr), {
    kind: 'event',
    eventId: 'abc123def456ghi789jkl0mnop',
    calendarId: 'me@example.com',
  });
});

test('recurring instances keep their instance id', () => {
  const attr = encode('abc123_20261109T130000Z me@example.com');

  assert.deepStrictEqual(parseGridId(attr), {
    kind: 'event',
    eventId: 'abc123_20261109T130000Z',
    calendarId: 'me@example.com',
  });
});

test('task blocks carry the task id as is', () => {
  assert.deepStrictEqual(parseGridId('tasks_AbCdEfGh12345678'), {
    kind: 'task',
    taskId: 'AbCdEfGh12345678',
  });
});

test('all-day recurring instances use a date-only suffix', () => {
  assert.deepStrictEqual(parseGridId(encode('abc123_20261109 me@example.com')), {
    kind: 'event',
    eventId: 'abc123_20261109',
    calendarId: 'me@example.com',
  });
});

test('ids with a leading underscore are events too', () => {
  assert.deepStrictEqual(parseGridId(encode('_e1m7asj9c4m6ab me@example.com')), {
    kind: 'event',
    eventId: '_e1m7asj9c4m6ab',
    calendarId: 'me@example.com',
  });
});

test('holiday ids lead with the date and decode to their calendar', () => {
  assert.deepStrictEqual(
    parseGridId(encode('20261123_9tm4abc en.ar#holiday@group.v.calendar.google.com')),
    {
      kind: 'event',
      eventId: '20261123_9tm4abc',
      calendarId: 'en.ar#holiday@group.v.calendar.google.com',
    },
  );
});

test('anything else is not ours to touch', () => {
  assert.strictEqual(parseGridId('_WL_179539200000'), undefined);
  assert.strictEqual(parseGridId('appt_4bnlqvjsgve'), undefined);
  assert.strictEqual(parseGridId('tasks_'), undefined);
  assert.strictEqual(parseGridId('%%%'), undefined);
  assert.strictEqual(parseGridId(encode('just-one-word')), undefined);
});
