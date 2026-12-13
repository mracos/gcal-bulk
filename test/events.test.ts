import test from 'node:test';
import assert from 'node:assert';
import {
  appendDescription,
  editGuests,
  inversePatch,
  retitle,
  rsvp,
  setDuration,
  setFields,
  shift,
  startAt,
  type CalEvent,
} from '../utils/events.ts';

const SP = 'America/Sao_Paulo';

const mine = (overrides: Partial<CalEvent> = {}): CalEvent => ({
  id: 'ev1',
  summary: 'Weekly sync',
  start: { dateTime: '2026-11-10T09:00:00-03:00', timeZone: SP },
  end: { dateTime: '2026-11-10T09:45:00-03:00', timeZone: SP },
  organizer: { email: 'me@example.com', self: true },
  ...overrides,
});

const theirs = (overrides: Partial<CalEvent> = {}): CalEvent =>
  mine({
    organizer: { email: 'boss@example.com' },
    attendees: [
      { email: 'boss@example.com', organizer: true, responseStatus: 'accepted' },
      { email: 'me@example.com', self: true, responseStatus: 'needsAction' },
      { email: 'peer@example.com', responseStatus: 'accepted' },
    ],
    ...overrides,
  });

test('shift moves both ends on the wall clock, in the event zone', () => {
  assert.deepStrictEqual(shift(mine(), 90, 'UTC'), {
    patch: {
      start: { dateTime: '2026-11-10T10:30:00', timeZone: SP },
      end: { dateTime: '2026-11-10T11:15:00', timeZone: SP },
    },
  });
});

test('shift by a day keeps the clock time across a DST change', () => {
  // US clocks go back on 2026-11-01: 09:00 EDT the day before stays 09:00.
  const ev = mine({
    start: { dateTime: '2026-10-31T09:00:00-04:00', timeZone: 'America/New_York' },
    end: { dateTime: '2026-10-31T10:00:00-04:00', timeZone: 'America/New_York' },
  });

  const change = shift(ev, 1440, SP);

  assert.deepStrictEqual(change, {
    patch: {
      start: { dateTime: '2026-11-01T09:00:00', timeZone: 'America/New_York' },
      end: { dateTime: '2026-11-01T10:00:00', timeZone: 'America/New_York' },
    },
  });
});

test('shift falls back to the calendar zone when the event has none', () => {
  const ev = mine({
    start: { dateTime: '2026-11-10T12:00:00Z' },
    end: { dateTime: '2026-11-10T13:00:00Z' },
  });

  assert.deepStrictEqual(shift(ev, 30, SP), {
    patch: {
      start: { dateTime: '2026-11-10T09:30:00', timeZone: SP },
      end: { dateTime: '2026-11-10T10:30:00', timeZone: SP },
    },
  });
});

test('all-day events move by whole days only', () => {
  const ev = mine({ start: { date: '2026-11-10' }, end: { date: '2026-11-11' } });

  assert.deepStrictEqual(shift(ev, 2880, SP), {
    patch: { start: { date: '2026-11-12' }, end: { date: '2026-11-13' } },
  });
  assert.deepStrictEqual(shift(ev, 60, SP), {
    skip: 'all-day events only move by whole days',
  });
  assert.deepStrictEqual(startAt(ev, '10:00', SP), {
    skip: 'all-day events have no start time',
  });
});

test("edits skip other people's events unless guests can modify", () => {
  assert.deepStrictEqual(shift(theirs(), 30, SP), {
    skip: "not yours to edit (you're a guest)",
  });
  assert.ok('patch' in shift(theirs({ guestsCanModify: true }), 30, SP));
});

test('startAt keeps the date and the duration', () => {
  assert.deepStrictEqual(startAt(mine(), '14:30', 'UTC'), {
    patch: {
      start: { dateTime: '2026-11-10T14:30:00', timeZone: SP },
      end: { dateTime: '2026-11-10T15:15:00', timeZone: SP },
    },
  });
  assert.throws(() => startAt(mine(), '25:00', SP), /Not an HH:MM time/);
});

test('setDuration moves only the end', () => {
  assert.deepStrictEqual(setDuration(mine(), 25, SP), {
    patch: { end: { dateTime: '2026-11-10T09:25:00', timeZone: SP } },
  });
});

test('rsvp changes only my entry and sends the rest back intact', () => {
  const ev = theirs();

  const change = rsvp(ev, 'declined', 'out that week');

  assert.deepStrictEqual(change, {
    patch: {
      attendees: [
        ev.attendees![0],
        {
          email: 'me@example.com',
          self: true,
          responseStatus: 'declined',
          comment: 'out that week',
        },
        ev.attendees![2],
      ],
    },
  });
  assert.deepStrictEqual(rsvp(mine(), 'declined'), { skip: "you're not a guest" });
});

test('retitle prefixes once, or finds and replaces', () => {
  assert.deepStrictEqual(retitle(mine(), { prefix: '[moved] ' }), {
    patch: { summary: '[moved] Weekly sync' },
  });
  assert.deepStrictEqual(
    retitle(mine({ summary: '[moved] Weekly sync' }), { prefix: '[moved] ' }),
    {
      skip: 'title unchanged',
    },
  );
  assert.deepStrictEqual(retitle(mine(), { find: 'Weekly', replace: 'Biweekly' }), {
    patch: { summary: 'Biweekly sync' },
  });
});

test('appendDescription adds a paragraph', () => {
  assert.deepStrictEqual(appendDescription(mine({ description: 'Agenda' }), 'Moved by bulk'), {
    patch: { description: 'Agenda\n\nMoved by bulk' },
  });
  assert.deepStrictEqual(appendDescription(mine(), 'Moved by bulk'), {
    patch: { description: 'Moved by bulk' },
  });
});

test('setFields passes color, busy/free and visibility through', () => {
  assert.deepStrictEqual(setFields(mine(), { colorId: '5', transparency: 'transparent' }), {
    patch: { colorId: '5', transparency: 'transparent' },
  });
});

test('a guest can set color and busy/free on their own copy, but not visibility', () => {
  assert.deepStrictEqual(setFields(theirs(), { colorId: '11' }), { patch: { colorId: '11' } });
  assert.deepStrictEqual(setFields(theirs(), { transparency: 'transparent' }), {
    patch: { transparency: 'transparent' },
  });
  assert.deepStrictEqual(setFields(theirs(), { visibility: 'private' }), {
    skip: "not yours to edit (you're a guest)",
  });
});

test('editGuests adds and removes by email, never dropping me or the organizer', () => {
  const ev = theirs({ guestsCanModify: true });

  const change = editGuests(
    ev,
    ['New@Example.com', 'peer@example.com'],
    ['PEER@example.com', 'me@example.com', 'boss@example.com'],
  );

  assert.deepStrictEqual(change, {
    patch: {
      attendees: [ev.attendees![0], ev.attendees![1], { email: 'new@example.com' }],
    },
  });
  assert.deepStrictEqual(editGuests(ev, ['peer@example.com'], []), { skip: 'guests unchanged' });
});

test('inversePatch restores what a patch overwrote, clearing what was absent', () => {
  const ev = mine({ colorId: '3' });

  const inverse = inversePatch(ev, { colorId: '5', description: 'x', attendees: [] });

  assert.deepStrictEqual(inverse, { colorId: '3', description: null, attendees: [] });
});
