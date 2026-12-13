import {
  appendDescription,
  canEdit,
  editGuests,
  inversePatch,
  retitle,
  rsvp,
  setDuration,
  setFields,
  shift,
  startAt,
  type CalEvent,
  type Change,
  type EventPatch,
  type ResponseStatus,
  type TitleEdit,
} from './events.ts';
import type { CalendarClient, SendUpdates } from './calendar-client.ts';

export type EventAction =
  | { kind: 'shift'; minutes: number }
  | { kind: 'startAt'; time: string }
  | { kind: 'duration'; minutes: number }
  | { kind: 'rsvp'; status: ResponseStatus; comment?: string }
  | { kind: 'retitle'; edit: TitleEdit }
  | { kind: 'describe'; text: string }
  | { kind: 'fields'; fields: Pick<EventPatch, 'colorId' | 'transparency' | 'visibility'> }
  | { kind: 'guests'; add: string[]; remove: string[] }
  | { kind: 'moveTo'; calendarId: string }
  | { kind: 'delete' };

export type Target = { calendarId: string; eventId: string };

// What applying the action will do to one event.
export type Step =
  | { kind: 'patch'; patch: EventPatch }
  | { kind: 'moveTo'; calendarId: string }
  // Deleting my own event cancels it for everyone; deleting someone else's
  // only takes it off my calendar.
  | { kind: 'delete'; forEveryone: boolean }
  | { kind: 'skip'; reason: string };

export type Planned = { target: Target; event: CalEvent; step: Step };

const fromChange = (change: Change): Step =>
  'patch' in change
    ? { kind: 'patch', patch: change.patch }
    : { kind: 'skip', reason: change.skip };

export function stepFor(event: CalEvent, action: EventAction, timeZone: string): Step {
  switch (action.kind) {
    case 'shift':
      return fromChange(shift(event, action.minutes, timeZone));
    case 'startAt':
      return fromChange(startAt(event, action.time, timeZone));
    case 'duration':
      return fromChange(setDuration(event, action.minutes, timeZone));
    case 'rsvp':
      return fromChange(rsvp(event, action.status, action.comment));
    case 'retitle':
      return fromChange(retitle(event, action.edit));
    case 'describe':
      return fromChange(appendDescription(event, action.text));
    case 'fields':
      return fromChange(setFields(event, action.fields));
    case 'guests':
      return fromChange(editGuests(event, action.add, action.remove));
    case 'moveTo':
      return canEdit(event)
        ? { kind: 'moveTo', calendarId: action.calendarId }
        : { kind: 'skip', reason: "not yours to move (you're a guest)" };
    case 'delete':
      return { kind: 'delete', forEveryone: event.organizer?.self === true };
  }
}

// Reads every target fresh, so the plan reflects the event as it is now, not
// as the grid last drew it.
export async function planEvents(
  client: Pick<CalendarClient, 'getEvent'>,
  targets: Target[],
  action: EventAction,
  timeZone: string,
): Promise<Planned[]> {
  const planned: Planned[] = [];
  for (const target of targets) {
    const event = await client.getEvent(target.calendarId, target.eventId);
    planned.push({ target, event, step: stepFor(event, action, timeZone) });
  }
  return planned;
}

// How to put one applied step back. Deletes have none.
export type UndoEntry =
  | { kind: 'patch'; target: Target; patch: Record<string, unknown> }
  | { kind: 'moveTo'; target: Target; calendarId: string };

export type ApplyOutcome = {
  done: Planned[];
  failed: { item: Planned; error: string }[];
  undo: UndoEntry[];
};

export type ApplyOptions = {
  // Requests in flight at once. Each event is its own request (batching would
  // not help: Google counts a batch of n as n against the rate limit), and
  // more than a few at once trips "rateLimitExceeded" on a busy week.
  concurrency?: number;
  onProgress?: (finished: number, total: number) => void;
};

// Runs fn over items with at most `limit` running at once, in input order.
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

// One failure does not stop the batch, and the outcome says which events went
// through, listed in plan order whatever order the requests finished in.
export async function applyPlan(
  client: Pick<CalendarClient, 'patchEvent' | 'deleteEvent' | 'moveEvent'>,
  plan: Planned[],
  sendUpdates: SendUpdates,
  { concurrency = 3, onProgress }: ApplyOptions = {},
): Promise<ApplyOutcome> {
  const acting = plan.filter((item) => item.step.kind !== 'skip');
  const results = new Map<Planned, { undo?: UndoEntry; error?: string }>();
  let finished = 0;

  await pool(acting, concurrency, async (item) => {
    const { target, event, step } = item;
    try {
      let undo: UndoEntry | undefined;
      if (step.kind === 'patch') {
        await client.patchEvent(target.calendarId, target.eventId, step.patch, sendUpdates);
        undo = { kind: 'patch', target, patch: inversePatch(event, step.patch) };
      } else if (step.kind === 'moveTo') {
        await client.moveEvent(target.calendarId, target.eventId, step.calendarId, sendUpdates);
        undo = {
          kind: 'moveTo',
          target: { calendarId: step.calendarId, eventId: target.eventId },
          calendarId: target.calendarId,
        };
      } else if (step.kind === 'delete') {
        await client.deleteEvent(target.calendarId, target.eventId, sendUpdates);
      }
      results.set(item, { undo });
    } catch (err) {
      results.set(item, { error: err instanceof Error ? err.message : String(err) });
    }
    onProgress?.(++finished, acting.length);
  });

  const outcome: ApplyOutcome = { done: [], failed: [], undo: [] };
  for (const item of acting) {
    const result = results.get(item)!;
    if (result.error !== undefined) {
      outcome.failed.push({ item, error: result.error });
    } else {
      outcome.done.push(item);
      if (result.undo) outcome.undo.push(result.undo);
    }
  }
  return outcome;
}

export async function undoEvents(
  client: Pick<CalendarClient, 'patchEvent' | 'moveEvent'>,
  entries: UndoEntry[],
  sendUpdates: SendUpdates,
): Promise<{ restored: number; failed: string[] }> {
  let restored = 0;
  const failed: string[] = [];
  for (const entry of entries) {
    try {
      if (entry.kind === 'patch') {
        const { calendarId, eventId } = entry.target;
        await client.patchEvent(calendarId, eventId, entry.patch, sendUpdates);
      } else {
        const { calendarId, eventId } = entry.target;
        await client.moveEvent(calendarId, eventId, entry.calendarId, sendUpdates);
      }
      restored++;
    } catch (err) {
      failed.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { restored, failed };
}
