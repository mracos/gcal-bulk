import { GlobalRegistrator } from '@happy-dom/global-registrator';
import test, { after, afterEach } from 'node:test';
import assert from 'node:assert';

GlobalRegistrator.register();
after(() => GlobalRegistrator.unregister());

const { startGridSelection, selectable } = await import('../utils/ui/grid-select.ts');

// base64url without padding, as Calendar writes data-eventid.
const encode = (s: string) =>
  Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const EVENT = encode('abc123def456 me@example.com');
const HOLIDAY = encode('20261123_9tm4abc en.ar#holiday@group.v.calendar.google.com');
const TASK = 'tasks_AbCdEfGh12345678';

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  document.body.innerHTML = '';
});

// A grid where Calendar's own handler records the clicks it gets.
function setup() {
  document.body.innerHTML = `
    <div class="block" data-eventid="${EVENT}"><span class="title">Weekly sync</span></div>
    <div class="block" data-eventid="${TASK}"><span>Pay rent</span></div>
    <div class="block" data-eventid="${HOLIDAY}"><span>Holiday</span></div>`;
  const calendarSaw: string[] = [];
  for (const block of document.querySelectorAll('.block')) {
    block.addEventListener('click', () => calendarSaw.push(block.getAttribute('data-eventid')!));
  }
  const changes: number[] = [];
  const grid = startGridSelection((selection) => changes.push(selection.size));
  stop = grid.stop;
  return { grid, calendarSaw, changes };
}

const block = (attr: string) => document.querySelector<HTMLElement>(`[data-eventid="${attr}"]`)!;
const clickOn = (el: Element, altKey: boolean) =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey }));

test('a plain click is left entirely to Calendar', () => {
  const { calendarSaw, changes } = setup();

  clickOn(block(EVENT).querySelector('.title')!, false);

  assert.deepStrictEqual(calendarSaw, [EVENT]);
  assert.deepStrictEqual(changes, []);
  assert.strictEqual(block(EVENT).classList.contains('gcal-bulk-selected'), false);
});

test('Option+click toggles selection and keeps the click from Calendar', () => {
  const { calendarSaw, changes } = setup();

  clickOn(block(EVENT).querySelector('.title')!, true);
  const outlined = block(EVENT).classList.contains('gcal-bulk-selected');
  clickOn(block(EVENT), true);

  assert.strictEqual(outlined, true);
  assert.strictEqual(block(EVENT).classList.contains('gcal-bulk-selected'), false);
  assert.deepStrictEqual(changes, [1, 0]);
  assert.deepStrictEqual(calendarSaw, []);
});

test('the press of an Option+click is kept from Calendar, a plain press is not', () => {
  setup();
  const pressesSeen: boolean[] = [];
  block(EVENT).addEventListener('pointerdown', (e) => pressesSeen.push(e.altKey));
  const press = (altKey: boolean) =>
    block(EVENT).dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true, altKey }),
    );

  const optionPressGoesOn = press(true);
  press(false);

  assert.strictEqual(optionPressGoesOn, false);
  assert.deepStrictEqual(pressesSeen, [false]);
});

test("Calendar's own capture listeners on window and document miss an Option+click", () => {
  setup();
  // Registered after ours, as at document_start, and in the capture phase,
  // where Calendar listens.
  const calendarListening = new AbortController();
  const seen: string[] = [];
  for (const [where, target] of [
    ['window', window],
    ['document', document],
  ] as const) {
    for (const type of ['pointerdown', 'click']) {
      target.addEventListener(type, () => seen.push(`${where}:${type}`), {
        capture: true,
        signal: calendarListening.signal,
      });
    }
  }
  const fire = (type: string, altKey: boolean) =>
    block(EVENT).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, altKey }));

  fire('pointerdown', true);
  fire('click', true);
  const afterOptionClick = [...seen];
  fire('pointerdown', false);
  fire('click', false);
  calendarListening.abort();

  assert.deepStrictEqual(afterOptionClick, []);
  assert.deepStrictEqual(seen, [
    'window:pointerdown',
    'document:pointerdown',
    'window:click',
    'document:click',
  ]);
});

test('Option+click on a block we cannot act on passes through to Calendar', () => {
  const { calendarSaw, changes } = setup();

  clickOn(block(HOLIDAY), true);

  assert.deepStrictEqual(calendarSaw, [HOLIDAY]);
  assert.deepStrictEqual(changes, []);
});

test('the outline comes back when Calendar redraws a selected block', async () => {
  setup();
  clickOn(block(TASK), true);

  block(TASK).replaceWith(Object.assign(document.createElement('div'), { className: 'block' }));
  document.querySelector('.block:not([data-eventid])')!.setAttribute('data-eventid', TASK);
  await new Promise((r) => setTimeout(r, 250));

  assert.strictEqual(block(TASK).classList.contains('gcal-bulk-selected'), true);
});

test('Esc clears the selection', () => {
  const { changes } = setup();
  clickOn(block(EVENT), true);
  clickOn(block(TASK), true);

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

  assert.deepStrictEqual(changes, [1, 2, 0]);
  assert.strictEqual(document.querySelectorAll('.gcal-bulk-selected').length, 0);
});

test('markBusy dims only the matching selected blocks', () => {
  const { grid } = setup();
  clickOn(block(EVENT), true);
  clickOn(block(TASK), true);

  grid.markBusy((item) => item.kind === 'task', true);

  assert.strictEqual(block(TASK).classList.contains('gcal-bulk-busy'), true);
  assert.strictEqual(block(EVENT).classList.contains('gcal-bulk-busy'), false);
});

test('tint colors selected events only, survives a redraw, and comes off', async () => {
  const { grid } = setup();
  clickOn(block(EVENT), true);
  clickOn(block(TASK), true);

  grid.tint('#d50000');
  const tinted = block(EVENT).style.getPropertyValue('--gcal-bulk-tint');
  block(EVENT).replaceWith(Object.assign(document.createElement('div'), { id: 'redrawn' }));
  document.getElementById('redrawn')!.setAttribute('data-eventid', EVENT);
  await new Promise((r) => setTimeout(r, 250));
  const afterRedraw = block(EVENT).classList.contains('gcal-bulk-tint');
  grid.tint(undefined);

  assert.strictEqual(tinted, '#d50000');
  assert.strictEqual(afterRedraw, true);
  assert.strictEqual(block(TASK).classList.contains('gcal-bulk-tint'), false);
  assert.strictEqual(block(EVENT).classList.contains('gcal-bulk-tint'), false);
});

// A day column: four events with a holiday and an aria-hidden copy between.
function setupDay() {
  const ids = ['aaa111', 'bbb222', 'ccc333', 'ddd444'].map((id) => encode(`${id} me@example.com`));
  document.body.innerHTML = `
    <div class="block" data-eventid="${ids[0]}">9:00</div>
    <div class="block" data-eventid="${HOLIDAY}">Holiday</div>
    <div class="block" data-eventid="${ids[1]}">10:00</div>
    <div class="block" aria-hidden="true" data-eventid="${ids[1]}">10:00 (copy)</div>
    <div class="block" data-eventid="${ids[2]}">11:00</div>
    <div class="block" data-eventid="${ids[3]}">12:00</div>`;
  const sizes: number[] = [];
  const grid = startGridSelection((selection) => sizes.push(selection.size));
  stop = grid.stop;
  return { ids: ids as [string, string, string, string], grid, sizes };
}

const shiftOptionClick = (el: Element) =>
  el.dispatchEvent(
    new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true, shiftKey: true }),
  );

test('Option+Shift+click selects the range from the last Option+click', () => {
  const { ids, sizes } = setupDay();

  clickOn(block(ids[0]), true);
  shiftOptionClick(block(ids[2]));

  assert.deepStrictEqual(sizes, [1, 3]);
  assert.deepStrictEqual(
    [...document.querySelectorAll('.gcal-bulk-selected')].map((e) => e.textContent),
    ['9:00', '10:00', '10:00 (copy)', '11:00'],
  );
});

test('a range works backwards too, and without an anchor is a plain toggle', () => {
  const { ids, sizes } = setupDay();

  shiftOptionClick(block(ids[3]));
  shiftOptionClick(block(ids[1]));

  assert.deepStrictEqual(sizes, [1, 3]);
  assert.strictEqual(block(ids[0]).classList.contains('gcal-bulk-selected'), false);
});

test('select all visible takes every selectable item once', () => {
  const { grid, sizes } = setupDay();

  grid.selectAll();

  assert.deepStrictEqual(sizes, [4]);
  assert.strictEqual(block(HOLIDAY).classList.contains('gcal-bulk-selected'), false);
});

test('selectable says why a block is out', () => {
  assert.strictEqual(selectable('appt_4bnlqvjsgve'), 'appointment schedule slot');
  assert.strictEqual(selectable('_WL_179539200000'), 'working location');
  assert.match(selectable(HOLIDAY) as string, /^read-only calendar en\.ar#holiday/);
  assert.deepStrictEqual(selectable(TASK), { kind: 'task', taskId: 'AbCdEfGh12345678' });
});
