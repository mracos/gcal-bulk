// The bar's action menu: what each entry asks for and what it turns into.
// build() throws on input the user has to fix; the bar shows the message.

import type { EventAction } from './bulk-events.ts';
import type { TaskTarget } from './push-tasks.ts';

export type InputSpec =
  | { type: 'none' }
  | { type: 'text'; placeholder: string }
  | { type: 'number'; placeholder: string }
  | { type: 'time' }
  | { type: 'date' }
  | { type: 'select'; options: [value: string, label: string][] }
  | { type: 'swatches'; options: [value: string, label: string, color: string][] };

export type ActionSpec<T> = {
  id: string;
  label: string;
  input: InputSpec;
  build(value: string): T;
};

const SHIFTS: [minutes: number, label: string][] = [
  [-60, '1 hour earlier'],
  [-30, '30 min earlier'],
  [-15, '15 min earlier'],
  [15, '15 min later'],
  [30, '30 min later'],
  [60, '1 hour later'],
  [120, '2 hours later'],
  [-1440, '1 day earlier'],
  [1440, '1 day later'],
  [10080, '1 week later'],
];

// Google's event color ids, with the names and shades the Calendar UI shows
// (the API's own palette endpoint still returns an older, paler set).
export const COLORS: [id: string, name: string, hex: string][] = [
  ['1', 'Lavender', '#7986cb'],
  ['2', 'Sage', '#33b679'],
  ['3', 'Grape', '#8e24aa'],
  ['4', 'Flamingo', '#e67c73'],
  ['5', 'Banana', '#f6bf26'],
  ['6', 'Tangerine', '#f4511e'],
  ['7', 'Peacock', '#039be5'],
  ['8', 'Graphite', '#616161'],
  ['9', 'Blueberry', '#3f51b5'],
  ['10', 'Basil', '#0b8043'],
  ['11', 'Tomato', '#d50000'],
];

export const colorHex = (id: string) => COLORS.find(([c]) => c === id)?.[2];

export function parseEmails(value: string): string[] {
  const emails = value
    .split(/[\s,;]+/)
    .map((e) => e.trim())
    .filter(Boolean);
  const bad = emails.filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  if (!emails.length) throw new Error('Type at least one email');
  if (bad.length) throw new Error(`Not an email: ${bad.join(', ')}`);
  return emails;
}

function positiveMinutes(value: string): number {
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes <= 0)
    throw new Error('Minutes must be a whole number above 0');
  return minutes;
}

function required(value: string, what: string): string {
  if (!value.trim()) throw new Error(`Type ${what}`);
  return value;
}

export const EVENT_ACTIONS: ActionSpec<EventAction>[] = [
  {
    id: 'shift',
    label: 'Move',
    input: { type: 'select', options: SHIFTS.map(([m, label]) => [String(m), label]) },
    build: (v) => ({ kind: 'shift', minutes: Number(v) }),
  },
  {
    id: 'startAt',
    label: 'Start at',
    input: { type: 'time' },
    build: (v) => ({ kind: 'startAt', time: required(v, 'a time') }),
  },
  {
    id: 'duration',
    label: 'Set duration (min)',
    input: { type: 'number', placeholder: '25' },
    build: (v) => ({ kind: 'duration', minutes: positiveMinutes(v) }),
  },
  {
    id: 'decline',
    label: 'Decline',
    input: { type: 'text', placeholder: 'Note to the organizer (optional)' },
    build: (v) => ({ kind: 'rsvp', status: 'declined', ...(v.trim() && { comment: v.trim() }) }),
  },
  {
    id: 'accept',
    label: 'Accept',
    input: { type: 'none' },
    build: () => ({ kind: 'rsvp', status: 'accepted' }),
  },
  {
    id: 'maybe',
    label: 'Maybe',
    input: { type: 'none' },
    build: () => ({ kind: 'rsvp', status: 'tentative' }),
  },
  {
    id: 'delete',
    label: 'Delete',
    input: { type: 'none' },
    build: () => ({ kind: 'delete' }),
  },
  {
    id: 'prefix',
    label: 'Add title prefix',
    input: { type: 'text', placeholder: '[moved] ' },
    build: (v) => ({ kind: 'retitle', edit: { prefix: required(v, 'a prefix') } }),
  },
  {
    id: 'replace',
    label: 'Replace in title',
    input: { type: 'text', placeholder: 'old -> new' },
    build: (v) => {
      const at = v.indexOf(' -> ');
      if (at <= 0) throw new Error('Write it as: old -> new');
      return { kind: 'retitle', edit: { find: v.slice(0, at), replace: v.slice(at + 4) } };
    },
  },
  {
    id: 'describe',
    label: 'Append to description',
    input: { type: 'text', placeholder: 'Text to add' },
    build: (v) => ({ kind: 'describe', text: required(v, 'the text') }),
  },
  {
    id: 'color',
    label: 'Color',
    input: { type: 'swatches', options: COLORS },
    build: (v) => {
      if (!colorHex(v)) throw new Error('Pick a color');
      return { kind: 'fields', fields: { colorId: v } };
    },
  },
  {
    id: 'busy',
    label: 'Show as',
    input: {
      type: 'select',
      options: [
        ['opaque', 'Busy'],
        ['transparent', 'Free'],
      ],
    },
    build: (v) => ({ kind: 'fields', fields: { transparency: v as 'opaque' | 'transparent' } }),
  },
  {
    id: 'visibility',
    label: 'Visibility',
    input: {
      type: 'select',
      options: [
        ['default', 'Default'],
        ['public', 'Public'],
        ['private', 'Private'],
      ],
    },
    build: (v) => ({
      kind: 'fields',
      fields: { visibility: v as 'default' | 'public' | 'private' },
    }),
  },
  {
    id: 'addGuests',
    label: 'Add guests',
    input: { type: 'text', placeholder: 'a@x.com, b@y.com' },
    build: (v) => ({ kind: 'guests', add: parseEmails(v), remove: [] }),
  },
  {
    id: 'removeGuests',
    label: 'Remove guests',
    input: { type: 'text', placeholder: 'a@x.com, b@y.com' },
    build: (v) => ({ kind: 'guests', add: [], remove: parseEmails(v) }),
  },
  {
    id: 'moveTo',
    label: 'Move to calendar',
    input: { type: 'text', placeholder: 'calendar id (an email)' },
    build: (v) => ({ kind: 'moveTo', calendarId: required(v, 'the calendar id').trim() }),
  },
];

export const TASK_ACTIONS: ActionSpec<TaskTarget>[] = [
  {
    id: 'nextWeek',
    label: 'A week later',
    input: { type: 'none' },
    build: () => ({ kind: 'nextWeek' }),
  },
  {
    id: 'toDate',
    label: 'Move to date',
    input: { type: 'date' },
    build: (v) => ({ kind: 'date', date: required(v, 'a date') }),
  },
];
