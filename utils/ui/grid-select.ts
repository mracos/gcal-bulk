// Selection in Calendar's grid by Option+click (Alt+click): toggles the event
// or task under the pointer, Esc clears. Plain clicks never reach this code,
// and Calendar's DOM is left alone except for an outline on what is selected.

import { isAppointmentSlot, isWorkingLocation, parseGridId, type GridItem } from '../grid.ts';

const STYLES = `
.gcal-bulk-selected { outline: 2px solid #1a73e8 !important; outline-offset: 1px; }
.gcal-bulk-busy { opacity: .35 !important; pointer-events: none; transition: opacity .2s; }
.gcal-bulk-tint { background-color: var(--gcal-bulk-tint) !important; border-color: var(--gcal-bulk-tint) !important; }
.gcal-bulk-tint * { background-color: transparent !important; }
`;

// Calendars that are not mine to change (holidays, birthdays, other people's
// shared calendars) have no address of their own.
const readOnlyCalendar = (calendarId: string) =>
  calendarId.includes('#') || !calendarId.includes('@');

// The item a block stands for, or why it can't be selected.
export function selectable(attr: string): GridItem | string {
  if (isAppointmentSlot(attr)) return 'appointment schedule slot';
  if (isWorkingLocation(attr)) return 'working location';
  const item = parseGridId(attr);
  if (!item) return `unrecognized block id ${attr.slice(0, 16)}`;
  if (item.kind === 'event' && readOnlyCalendar(item.calendarId)) {
    return `read-only calendar ${item.calendarId}`;
  }
  return item;
}

// Long enough to fold a burst of Calendar's DOM changes into one repaint,
// short enough that the outline is back before anyone notices it went.
const REPAINT_DELAY_MS = 150;

export type Selection = ReadonlyMap<string, GridItem>;

export function startGridSelection(onChange: (selection: Selection) => void) {
  const selected = new Map<string, GridItem>();

  // At document_start there is no <head> yet; <html> takes a <style> too.
  const style = document.createElement('style');
  style.textContent = STYLES;
  (document.head ?? document.documentElement).append(style);

  const blocksOf = (attr: string) =>
    document.querySelectorAll<HTMLElement>(`[data-eventid="${attr.replace(/["\\]/g, '\\$&')}"]`);

  // A color previewed on the selected events before it is applied.
  let tintColor: string | undefined;

  // Calendar redraws blocks as fresh elements, dropping our classes; put them
  // back on whatever now stands for a selected item, and only on those.
  function repaint() {
    for (const el of document.querySelectorAll<HTMLElement>(
      '.gcal-bulk-selected, .gcal-bulk-tint',
    )) {
      if (!selected.has(el.getAttribute('data-eventid') ?? '')) {
        el.classList.remove('gcal-bulk-selected', 'gcal-bulk-tint');
      }
    }
    for (const [attr, item] of selected) {
      const tinted = Boolean(tintColor) && item.kind === 'event';
      for (const el of blocksOf(attr)) {
        if (!el.classList.contains('gcal-bulk-selected')) el.classList.add('gcal-bulk-selected');
        el.classList.toggle('gcal-bulk-tint', tinted);
        if (tinted) el.style.setProperty('--gcal-bulk-tint', tintColor!);
      }
    }
  }

  // Watching the page costs something on every Calendar update, so it only
  // happens while there is a selection to keep painted.
  let pending: ReturnType<typeof setTimeout> | undefined;
  const observer = new MutationObserver(() => {
    pending ??= setTimeout(() => {
      pending = undefined;
      repaint();
    }, REPAINT_DELAY_MS);
  });

  function changed() {
    if (selected.size) {
      observer.observe(document.body, { childList: true, subtree: true });
    } else {
      observer.disconnect();
      clearTimeout(pending);
      pending = undefined;
    }
    repaint();
    onChange(selected);
  }

  // The block under an Option+click, if it is one we can act on.
  function target(e: MouseEvent): { attr: string; item: GridItem } | undefined {
    const node = e.target as Element | null;
    if (!e.altKey || typeof node?.closest !== 'function') return undefined;
    const block = node.closest('[data-eventid]');
    const attr = block?.getAttribute('data-eventid');
    if (!block || !attr || block.getAttribute('role') === 'dialog') return undefined;
    const result = selectable(attr);
    if (typeof result === 'string') {
      if (e.type === 'click') console.info(`[gcal-bulk] can't select: ${result}`);
      return undefined;
    }
    return { attr, item: result };
  }

  // Every selectable block on screen, once per item, in page order (Calendar
  // draws the grid day by day, each day top to bottom).
  function visibleItems(): [string, GridItem][] {
    const seen = new Map<string, GridItem>();
    for (const el of document.querySelectorAll<HTMLElement>('[data-eventid]')) {
      const attr = el.getAttribute('data-eventid') ?? '';
      if (seen.has(attr) || el.getAttribute('role') === 'dialog') continue;
      const result = selectable(attr);
      if (typeof result !== 'string') seen.set(attr, result);
    }
    return [...seen];
  }

  // Where a Shift range starts: the last block Option+clicked on.
  let anchor: string | undefined;

  function toggleOrRange(hit: { attr: string; item: GridItem }, range: boolean) {
    if (range && anchor && anchor !== hit.attr) {
      const items = visibleItems();
      const from = items.findIndex(([attr]) => attr === anchor);
      const to = items.findIndex(([attr]) => attr === hit.attr);
      if (from !== -1 && to !== -1) {
        const [lo, hi] = from < to ? [from, to] : [to, from];
        for (const [attr, item] of items.slice(lo, hi + 1)) selected.set(attr, item);
        return;
      }
    }
    if (selected.has(hit.attr)) {
      selected.delete(hit.attr);
    } else {
      selected.set(hit.attr, hit.item);
      anchor = hit.attr;
    }
  }

  // Calendar reacts to the press as well as the click (to open or start a
  // drag), so every part of an Option+click on a block is kept from it.
  // Cancelling pointerdown also stops the browser from firing mousedown and
  // mouseup at all (Pointer Events, compatibility mouse events).
  // Calendar listens on window in the capture phase too, so ours sit on
  // window, are registered first (the content script runs at document_start)
  // and stop the event there, other listeners on window included.
  const listening = new AbortController();
  for (const type of ['pointerdown', 'pointerup', 'click', 'dblclick']) {
    window.addEventListener(
      type,
      (e) => {
        const hit = target(e as MouseEvent);
        if (!hit) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (type !== 'click') return;
        toggleOrRange(hit, (e as MouseEvent).shiftKey);
        changed();
      },
      { capture: true, signal: listening.signal },
    );
  }

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && selected.size) {
        selected.clear();
        anchor = undefined;
        changed();
      }
    },
    { capture: true, signal: listening.signal },
  );

  return {
    // Dims the selected blocks that match while their change is in flight, so
    // the whole batch shows at once instead of as each request lands.
    markBusy(matches: (item: GridItem) => boolean, on: boolean) {
      for (const [attr, item] of selected) {
        if (!matches(item)) continue;
        for (const el of blocksOf(attr)) el.classList.toggle('gcal-bulk-busy', on);
      }
    },
    tint(color: string | undefined) {
      tintColor = color;
      repaint();
    },
    // Adds every selectable event and task on screen.
    selectAll() {
      for (const [attr, item] of visibleItems()) selected.set(attr, item);
      changed();
    },
    clear() {
      selected.clear();
      anchor = undefined;
      changed();
    },
    stop() {
      listening.abort();
      observer.disconnect();
      clearTimeout(pending);
      style.remove();
    },
  };
}
