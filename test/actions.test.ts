import test from 'node:test';
import assert from 'node:assert';
import { EVENT_ACTIONS, TASK_ACTIONS, parseEmails } from '../utils/actions.ts';

const event = (id: string) => EVENT_ACTIONS.find((a) => a.id === id)!;

test('every action has a unique id', () => {
  const ids = [...EVENT_ACTIONS, ...TASK_ACTIONS].map((a) => a.id);

  assert.strictEqual(new Set(ids).size, ids.length);
});

test('move presets become minute shifts', () => {
  assert.deepStrictEqual(event('shift').build('-30'), { kind: 'shift', minutes: -30 });
  assert.deepStrictEqual(event('shift').build('10080'), { kind: 'shift', minutes: 10080 });
});

test('replace in title splits on " -> "', () => {
  assert.deepStrictEqual(event('replace').build('Sync -> 1:1'), {
    kind: 'retitle',
    edit: { find: 'Sync', replace: '1:1' },
  });
  assert.throws(() => event('replace').build('Sync->1:1'), /old -> new/);
});

test('decline keeps an optional note', () => {
  assert.deepStrictEqual(event('decline').build('  out that week '), {
    kind: 'rsvp',
    status: 'declined',
    comment: 'out that week',
  });
  assert.deepStrictEqual(event('decline').build(''), { kind: 'rsvp', status: 'declined' });
});

test('inputs the user has to fix are explained', () => {
  assert.throws(() => event('duration').build('0'), /whole number above 0/);
  assert.throws(() => event('duration').build('2.5'), /whole number above 0/);
  assert.throws(() => event('startAt').build(''), /Type a time/);
  assert.throws(() => event('prefix').build('  '), /Type a prefix/);
});

test('parseEmails takes commas, spaces or semicolons and rejects non-emails', () => {
  assert.deepStrictEqual(parseEmails('a@x.com, b@y.org;c@z.io  d@w.dev'), [
    'a@x.com',
    'b@y.org',
    'c@z.io',
    'd@w.dev',
  ]);
  assert.throws(() => parseEmails('a@x.com, bob'), /Not an email: bob/);
  assert.throws(() => parseEmails(' , '), /at least one email/);
});

test('task actions', () => {
  const [nextWeek, toDate] = TASK_ACTIONS;

  assert.deepStrictEqual(nextWeek!.build(''), { kind: 'nextWeek' });
  assert.deepStrictEqual(toDate!.build('2026-12-01'), { kind: 'date', date: '2026-12-01' });
});
