import { moveDueOps, type SyncToken } from './tasks-pa.ts';
import { addDays } from './dates.ts';
import type { Snapshot } from './tasks-client.ts';

export type Move = { id: string; title: string; from: string; to: string };

export type TasksPort = {
  readAll(): Promise<Snapshot>;
  apply(since: SyncToken, ops: unknown[]): Promise<void>;
};

export type ApplyResult = { moved: Move[]; skipped: Move[] };

export type TaskTarget = { kind: 'nextWeek' } | { kind: 'date'; date: string };

// For tasks picked in the grid: a week after each one's own date, or all to
// one date. Completed tasks are left out, and so are undated ones, which the
// grid never shows anyway.
export async function previewSelected(
  client: TasksPort,
  ids: string[],
  target: TaskTarget,
): Promise<{ moves: Move[]; skipped: { title: string; reason: string }[] }> {
  const { tasks } = await client.readAll();
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const moves: Move[] = [];
  const skipped: { title: string; reason: string }[] = [];

  for (const id of ids) {
    const task = byId.get(id);
    if (!task) {
      skipped.push({ title: id, reason: 'not found' });
    } else if (!task.open) {
      skipped.push({ title: task.title, reason: 'already done' });
    } else if (!task.due) {
      skipped.push({ title: task.title, reason: 'has no date' });
    } else {
      const to = target.kind === 'date' ? target.date : addDays(task.due, 7);
      if (to === task.due) skipped.push({ title: task.title, reason: 'already on that date' });
      else moves.push({ id, title: task.title, from: task.due, to });
    }
  }
  return { moves, skipped };
}

// Re-reads before writing: versions must be current, and a task completed or
// re-dated since the preview is skipped rather than overwritten. All moves go
// out in a single Sync.
export async function applyMoves(
  client: TasksPort,
  moves: Move[],
  timeZone: string,
  nowMs: number,
  newId: () => string,
): Promise<ApplyResult> {
  const { tasks, token } = await client.readAll();
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const now: SyncToken = [Math.floor(nowMs / 1000), (nowMs % 1000) * 1e6];

  const moved: Move[] = [];
  const skipped: Move[] = [];
  const ops: unknown[] = [];
  for (const move of moves) {
    const task = byId.get(move.id);
    if (!task || !task.open || task.due !== move.from) {
      skipped.push(move);
      continue;
    }
    ops.push(...moveDueOps(task, move.to, timeZone, now, newId));
    moved.push(move);
  }

  if (ops.length) await client.apply(token, ops);
  return { moved, skipped };
}

export function reverse(moves: Move[]): Move[] {
  return moves.map((m) => ({ ...m, from: m.to, to: m.from }));
}
