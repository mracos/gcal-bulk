// What each bulk action does to one event, as a Calendar v3 PATCH body, or the
// reason it leaves the event alone. Rules: "Rules the event actions must
// follow" in docs/adrs/0001-api-first-bulk-actions.md.

import { addDays, addWallMinutes, wallClock, wallMinutesBetween } from './dates.ts';

export type EventTime = { dateTime?: string; date?: string; timeZone?: string };

export type ResponseStatus = 'needsAction' | 'declined' | 'tentative' | 'accepted';

export type Attendee = {
  email: string;
  self?: boolean;
  organizer?: boolean;
  responseStatus?: ResponseStatus;
  comment?: string;
};

// Subset of https://developers.google.com/calendar/api/v3/reference/events
export type CalEvent = {
  id: string;
  summary?: string;
  description?: string;
  colorId?: string;
  transparency?: 'opaque' | 'transparent';
  visibility?: 'default' | 'public' | 'private' | 'confidential';
  start: EventTime;
  end: EventTime;
  recurringEventId?: string;
  organizer?: { email?: string; self?: boolean };
  guestsCanModify?: boolean;
  attendees?: Attendee[];
};

export type EventPatch = Partial<
  Pick<
    CalEvent,
    | 'start'
    | 'end'
    | 'summary'
    | 'description'
    | 'colorId'
    | 'transparency'
    | 'visibility'
    | 'attendees'
  >
>;

export type Change = { patch: EventPatch } | { skip: string };

const isAllDay = (ev: CalEvent) => Boolean(ev.start.date && ev.end.date);

// Only the organizer's edits reach everyone; a guest editing without
// guestsCanModify changes their own copy only.
export function canEdit(ev: CalEvent): boolean {
  return ev.organizer?.self === true || ev.guestsCanModify === true;
}

function editable(ev: CalEvent, change: () => Change): Change {
  return canEdit(ev) ? change() : { skip: "not yours to edit (you're a guest)" };
}

function timed(ev: CalEvent, defaultTimeZone: string) {
  if (!ev.start.dateTime || !ev.end.dateTime) return undefined;
  const timeZone = ev.start.timeZone ?? defaultTimeZone;
  return {
    timeZone,
    start: wallClock(ev.start.dateTime, timeZone),
    end: wallClock(ev.end.dateTime, ev.end.timeZone ?? timeZone),
    endTimeZone: ev.end.timeZone ?? timeZone,
  };
}

export function shift(ev: CalEvent, minutes: number, defaultTimeZone: string): Change {
  return editable(ev, () => {
    if (isAllDay(ev)) {
      if (minutes % 1440 !== 0) return { skip: 'all-day events only move by whole days' };
      const days = minutes / 1440;
      return {
        patch: {
          start: { date: addDays(ev.start.date!, days) },
          end: { date: addDays(ev.end.date!, days) },
        },
      };
    }
    const t = timed(ev, defaultTimeZone);
    if (!t) return { skip: 'event has no time' };
    return {
      patch: {
        start: { dateTime: addWallMinutes(t.start, minutes), timeZone: t.timeZone },
        end: { dateTime: addWallMinutes(t.end, minutes), timeZone: t.endTimeZone },
      },
    };
  });
}

// Same day, new start time, same duration.
export function startAt(ev: CalEvent, hhmm: string, defaultTimeZone: string): Change {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) throw new Error(`Not an HH:MM time: ${hhmm}`);
  return editable(ev, () => {
    const t = timed(ev, defaultTimeZone);
    if (!t) return { skip: 'all-day events have no start time' };
    const start = `${t.start.slice(0, 10)}T${hhmm}:00`;
    const end = addWallMinutes(
      start,
      wallMinutesBetween(t.start, wallClock(ev.end.dateTime!, t.timeZone)),
    );
    return {
      patch: {
        start: { dateTime: start, timeZone: t.timeZone },
        end: { dateTime: end, timeZone: t.timeZone },
      },
    };
  });
}

export function setDuration(ev: CalEvent, minutes: number, defaultTimeZone: string): Change {
  return editable(ev, () => {
    const t = timed(ev, defaultTimeZone);
    if (!t) return { skip: 'all-day events have no duration to set' };
    return { patch: { end: { dateTime: addWallMinutes(t.start, minutes), timeZone: t.timeZone } } };
  });
}

// PATCH replaces the whole attendees array, so it goes back complete with
// only my own entry changed.
export function rsvp(ev: CalEvent, status: ResponseStatus, comment?: string): Change {
  const attendees = ev.attendees ?? [];
  if (!attendees.some((a) => a.self)) return { skip: "you're not a guest" };
  return {
    patch: {
      attendees: attendees.map((a) =>
        a.self ? { ...a, responseStatus: status, ...(comment !== undefined && { comment }) } : a,
      ),
    },
  };
}

export type TitleEdit = { prefix: string } | { find: string; replace: string };

export function retitle(ev: CalEvent, edit: TitleEdit): Change {
  return editable(ev, () => {
    const summary = ev.summary ?? '';
    const next =
      'prefix' in edit
        ? summary.startsWith(edit.prefix)
          ? summary
          : edit.prefix + summary
        : summary.split(edit.find).join(edit.replace);
    return next === summary ? { skip: 'title unchanged' } : { patch: { summary: next } };
  });
}

export function appendDescription(ev: CalEvent, text: string): Change {
  return editable(ev, () => ({
    patch: { description: ev.description ? `${ev.description}\n\n${text}` : text },
  }));
}

// Color and busy/free live on each person's own copy of an event, so a guest
// may set them; visibility is the event's, so only its editor may.
const OWN_COPY_FIELDS = new Set(['colorId', 'transparency']);

export function setFields(
  ev: CalEvent,
  fields: Pick<EventPatch, 'colorId' | 'transparency' | 'visibility'>,
): Change {
  const ownCopyOnly = Object.keys(fields).every((key) => OWN_COPY_FIELDS.has(key));
  return ownCopyOnly ? { patch: fields } : editable(ev, () => ({ patch: fields }));
}

export function editGuests(ev: CalEvent, add: string[], remove: string[]): Change {
  return editable(ev, () => {
    const current = ev.attendees ?? [];
    const drop = new Set(remove.map((e) => e.toLowerCase()));
    const kept = current.filter((a) => a.self || a.organizer || !drop.has(a.email.toLowerCase()));
    const present = new Set(kept.map((a) => a.email.toLowerCase()));
    const added = [...new Set(add.map((e) => e.toLowerCase()))]
      .filter((e) => !present.has(e) && !drop.has(e)) // remove wins over add
      .map((email) => ({ email }));
    const next = [...kept, ...added];
    return next.length === current.length && added.length === 0
      ? { skip: 'guests unchanged' }
      : { patch: { attendees: next } };
  });
}

// The PATCH that puts back what `patch` overwrote. Fields the event did not
// have go back as null, which clears them; attendees go back as [].
export function inversePatch(ev: CalEvent, patch: EventPatch): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(patch).map((key) => {
      const original = ev[key as keyof EventPatch];
      return [key, original ?? (key === 'attendees' ? [] : null)];
    }),
  );
}
