// Turns the bar's clicks into plans, writes and undos, keeping what was
// previewed and what can be put back. No DOM here; the clients are injected.

import { EVENT_ACTIONS, TASK_ACTIONS, colorHex } from '../actions.ts';
import {
  applyPlan,
  planEvents,
  undoEvents,
  type Planned,
  type Step,
  type UndoEntry,
} from '../bulk-events.ts';
import { applyMoves, previewSelected, reverse, type Move, type TasksPort } from '../push-tasks.ts';
import type { CalendarClient } from '../calendar-client.ts';
import type { GridItem } from '../grid.ts';
import type { BarHandlers, PreviewView } from './bar.ts';

export type ControllerDeps = {
  calendar: () => Pick<CalendarClient, 'getEvent' | 'patchEvent' | 'deleteEvent' | 'moveEvent'>;
  tasks: () => TasksPort;
  selection: () => Iterable<GridItem>;
  clearSelection: () => void;
  selectAll: () => void;
  markBusy: (matches: (item: GridItem) => boolean, on: boolean) => void;
  // Shows the selected events in a color before it is applied; undefined clears.
  tint: (color: string | undefined) => void;
  timeZone: () => string;
  nowMs: () => number;
  newId: () => string;
};

type Pending = { group: 'events'; plan: Planned[] } | { group: 'tasks'; moves: Move[] };
type Undo = { group: 'events'; entries: UndoEntry[] } | { group: 'tasks'; moves: Move[] };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// "2026-11-10T10:30:00" -> "11-10 10:30"
const short = (wall: string) => `${wall.slice(5, 10)} ${wall.slice(11, 16)}`;

export function noteFor(step: Step): string {
  switch (step.kind) {
    case 'skip':
      return `skipped: ${step.reason}`;
    case 'delete':
      return step.forEveryone ? 'cancels it for everyone' : 'removes it from your calendar';
    case 'moveTo':
      return `-> ${step.calendarId}`;
    case 'patch': {
      const start = step.patch.start;
      if (start?.dateTime) return `-> ${short(start.dateTime)}`;
      if (start?.date) return `-> ${start.date}`;
      return 'will change';
    }
  }
}

export function createController(deps: ControllerDeps): BarHandlers {
  let pending: Pending | undefined;
  let lastUndo: Undo | undefined;
  let failedEvents: Planned[] = [];

  const ofKind = <K extends GridItem['kind']>(kind: K) =>
    [...deps.selection()].filter((i): i is Extract<GridItem, { kind: K }> => i.kind === kind);

  async function applyEvents(
    plan: Planned[],
    notifyGuests: boolean,
    onProgress: (finished: number, total: number) => void,
    earlierUndo: UndoEntry[],
  ) {
    const ids = new Set(plan.filter((p) => p.step.kind !== 'skip').map((p) => p.target.eventId));
    deps.markBusy((i) => i.kind === 'event' && ids.has(i.eventId), true);
    const outcome = await applyPlan(deps.calendar(), plan, notifyGuests ? 'all' : 'none', {
      onProgress,
    });
    // Deleted blocks stay dimmed until Calendar drops them; everything else
    // is redrawn by Calendar and gets its normal look back.
    const gone = new Set(
      outcome.done.filter((p) => p.step.kind === 'delete').map((p) => p.target.eventId),
    );
    deps.markBusy((i) => i.kind === 'event' && ids.has(i.eventId) && !gone.has(i.eventId), false);

    failedEvents = outcome.failed.map((f) => f.item);
    const entries = [...earlierUndo, ...outcome.undo];
    lastUndo = { group: 'events', entries };
    const failed = outcome.failed.length
      ? ` ${outcome.failed.length} failed: ${outcome.failed[0]!.error}`
      : '';
    return {
      summary: `Done: ${plural(outcome.done.length, 'event')}.${failed}`,
      canUndo: entries.length > 0,
      retry: failedEvents.length,
    };
  }

  return {
    async preview(group, actionId, value): Promise<PreviewView> {
      if (group === 'events') {
        const action = EVENT_ACTIONS.find((a) => a.id === actionId)!.build(value);
        const targets = ofKind('event').map(({ calendarId, eventId }) => ({ calendarId, eventId }));
        const plan = await planEvents(deps.calendar(), targets, action, deps.timeZone());
        pending = { group, plan };
        const acting = plan.filter((p) => p.step.kind !== 'skip').length;
        return {
          summary: `${plural(acting, 'event')} will change${acting < plan.length ? `, ${plan.length - acting} skipped` : ''}`,
          items: plan.map((p) => ({ title: p.event.summary ?? '', note: noteFor(p.step) })),
          canApply: acting > 0,
          ...(action.kind === 'delete' && {
            warning:
              "Deleting can't be undone from here; Calendar keeps deleted events in its trash.",
          }),
        };
      }

      const target = TASK_ACTIONS.find((a) => a.id === actionId)!.build(value);
      const ids = ofKind('task').map((t) => t.taskId);
      const { moves, skipped } = await previewSelected(deps.tasks(), ids, target);
      pending = { group, moves };
      return {
        summary: `${plural(moves.length, 'task')} will move${skipped.length ? `, ${skipped.length} skipped` : ''}`,
        items: [
          ...moves.map((m) => ({ title: m.title, note: `${m.from} -> ${m.to}` })),
          ...skipped.map((s) => ({ title: s.title, note: `skipped: ${s.reason}` })),
        ],
        canApply: moves.length > 0,
      };
    },

    async apply(notifyGuests, onProgress) {
      if (!pending) throw new Error('Nothing previewed');
      const current = pending;
      pending = undefined;
      // Calendar redraws the applied events in their real color.
      deps.tint(undefined);

      if (current.group === 'events')
        return applyEvents(current.plan, notifyGuests, onProgress, []);
      failedEvents = [];

      const taskIds = new Set(current.moves.map((m) => m.id));
      const inMoves = (i: GridItem) => i.kind === 'task' && taskIds.has(i.taskId);
      deps.markBusy(inMoves, true);
      const { moved, skipped } = await applyMoves(
        deps.tasks(),
        current.moves,
        deps.timeZone(),
        deps.nowMs(),
        deps.newId,
      ).finally(() => deps.markBusy(inMoves, false));
      lastUndo = { group: 'tasks', moves: reverse(moved) };
      const changed = skipped.length
        ? ` ${plural(skipped.length, 'task')} changed meanwhile, left alone.`
        : '';
      return {
        summary: `Moved ${plural(moved.length, 'task')}.${changed}`,
        canUndo: moved.length > 0,
        retry: 0,
      };
    },

    // Sends again only the events whose request failed last time; what they
    // change joins the same undo as the rest of the batch.
    async retry(notifyGuests, onProgress) {
      if (!failedEvents.length) throw new Error('Nothing to retry');
      const earlier = lastUndo?.group === 'events' ? lastUndo.entries : [];
      return applyEvents(failedEvents, notifyGuests, onProgress, earlier);
    },

    async undo(notifyGuests) {
      if (!lastUndo) throw new Error('Nothing to undo');
      const current = lastUndo;
      lastUndo = undefined;

      if (current.group === 'events') {
        const { restored, failed } = await undoEvents(
          deps.calendar(),
          current.entries,
          notifyGuests ? 'all' : 'none',
        );
        return `Put back ${plural(restored, 'event')}.${failed.length ? ` ${failed.length} failed: ${failed[0]}` : ''}`;
      }

      const { moved } = await applyMoves(
        deps.tasks(),
        current.moves,
        deps.timeZone(),
        deps.nowMs(),
        deps.newId,
      );
      return `Put back ${plural(moved.length, 'task')}.`;
    },

    // Picking a color tints the selected events right away; anything else
    // takes the tint off.
    inputChanged(group, actionId, value) {
      deps.tint(group === 'events' && actionId === 'color' ? colorHex(value) : undefined);
    },

    selectAll() {
      deps.selectAll();
    },

    clear() {
      pending = undefined;
      deps.tint(undefined);
      deps.clearSelection();
    },
  };
}
