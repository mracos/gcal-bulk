// The floating bar: pick an action, preview it, apply, undo. Lives in a
// shadow root so Calendar's styles and ours never mix. The content script
// supplies what each step does; this file only draws and routes clicks.

import { EVENT_ACTIONS, TASK_ACTIONS, type InputSpec } from '../actions.ts';

export type Group = 'events' | 'tasks';

export type PreviewView = {
  summary: string;
  items: { title: string; note: string }[];
  canApply: boolean;
  warning?: string;
};

// `retry` counts the events whose request failed and can be sent again.
export type DoneView = { summary: string; canUndo: boolean; retry: number };

export type BarHandlers = {
  preview(group: Group, actionId: string, value: string): Promise<PreviewView>;
  apply(
    notifyGuests: boolean,
    onProgress: (finished: number, total: number) => void,
  ): Promise<DoneView>;
  retry(
    notifyGuests: boolean,
    onProgress: (finished: number, total: number) => void,
  ): Promise<DoneView>;
  undo(notifyGuests: boolean): Promise<string>;
  // Every change of action or value while choosing, for live previews.
  inputChanged(group: Group, actionId: string, value: string): void;
  selectAll(): void;
  clear(): void;
};

const STYLES = `
:host { all: initial; }
:host([hidden]) { display: none; }
.bar {
  position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 2147483000;
  width: min(560px, calc(100vw - 32px)); box-sizing: border-box;
  background: #fff; color: #1f1f1f; border-radius: 16px; padding: 12px 16px;
  box-shadow: 0 4px 8px 3px rgba(0,0,0,.15), 0 1px 3px rgba(0,0,0,.3);
  font: 14px/20px 'Google Sans', Roboto, Arial, sans-serif;
  display: flex; gap: 10px; align-items: stretch;
}
.content { flex: 1; min-width: 0; }
.grip {
  flex: 0 0 10px; cursor: grab; border-radius: 4px; touch-action: none;
  background: radial-gradient(circle, #a0a4a8 1.2px, transparent 1.6px) 0 0 / 5px 5px;
}
.grip:active { cursor: grabbing; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.count { font-weight: 500; margin-right: auto; }
select, input[type=text], input[type=number], input[type=time], input[type=date] {
  font: inherit; padding: 6px 8px; border: 1px solid #c4c7c5; border-radius: 8px;
  background: #fff; color: inherit; min-width: 0;
}
input[type=text] { flex: 1 1 160px; }
button {
  font: inherit; font-weight: 500; border: 0; border-radius: 20px; padding: 6px 16px;
  cursor: pointer; background: #0b57d0; color: #fff;
}
button.text { background: transparent; color: #0b57d0; padding: 6px 10px; }
button:disabled { opacity: .5; cursor: default; }
.notify { display: flex; gap: 4px; align-items: center; color: #444746; font-size: 13px; }
.msg { margin-top: 8px; color: #444746; }
.error { color: #b3261e; }
.warn { color: #8c5000; }
.swatches { display: flex; gap: 6px; flex-wrap: wrap; }
.swatch {
  width: 20px; height: 20px; padding: 0; border-radius: 50%;
  box-shadow: inset 0 0 0 1px rgba(0,0,0,.15);
}
.swatch.chosen { box-shadow: 0 0 0 2px #fff, 0 0 0 4px #1f1f1f; }
ul { margin: 8px 0 0; padding: 0; list-style: none; max-height: 180px; overflow: auto; }
li { display: flex; justify-content: space-between; gap: 12px; padding: 3px 0; border-top: 1px solid #e3e3e3; }
li span:last-child { color: #444746; white-space: nowrap; }
@media (prefers-color-scheme: dark) {
  .bar { background: #282a2c; color: #e3e3e3; }
  select, input { background: #1f1f1f; border-color: #5e5e5e; }
  .msg, .notify, li span:last-child { color: #c4c7c5; }
  li { border-top-color: #444746; }
  button { background: #a8c7fa; color: #062e6f; }
  button.text { background: transparent; color: #a8c7fa; }
}
`;

// Element props are plain DOM properties (textContent, className, value...).
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

// An action's input: its node, its current value, and a hook for changes.
type Field = { node: HTMLElement; value(): string; onChange(fn: () => void): void };

function fieldOf(node: HTMLInputElement | HTMLSelectElement): Field {
  return {
    node,
    value: () => node.value,
    onChange: (fn) => node.addEventListener('input', fn),
  };
}

function swatches(options: [value: string, label: string, color: string][]): Field {
  let chosen = '';
  const listeners: (() => void)[] = [];
  const row = el('span', { className: 'swatches' });
  for (const [value, label, color] of options) {
    const swatch = el('button', { className: 'swatch', title: label, type: 'button' });
    swatch.style.background = color;
    swatch.setAttribute('aria-label', label);
    swatch.addEventListener('click', () => {
      chosen = value;
      for (const s of row.children) s.classList.toggle('chosen', s === swatch);
      listeners.forEach((fn) => fn());
    });
    row.append(swatch);
  }
  return { node: row, value: () => chosen, onChange: (fn) => listeners.push(fn) };
}

function inputFor(spec: InputSpec): Field | undefined {
  switch (spec.type) {
    case 'none':
      return undefined;
    case 'swatches':
      return swatches(spec.options);
    case 'select':
      return fieldOf(
        el(
          'select',
          {},
          ...spec.options.map(([value, label]) => el('option', { value, textContent: label })),
        ),
      );
    case 'text':
    case 'number':
      return fieldOf(el('input', { type: spec.type, placeholder: spec.placeholder }));
    case 'time':
    case 'date':
      return fieldOf(el('input', { type: spec.type }));
  }
}

export function mountBar(handlers: BarHandlers) {
  const host = el('div', { id: 'gcal-bulk-bar' });
  const root = host.attachShadow({ mode: 'open' });
  root.append(el('style', { textContent: STYLES }));
  const grip = el('div', {
    className: 'grip',
    title: 'Drag to move. Double-click to put back.',
  });
  const content = el('div', { className: 'content' });
  const bar = el('div', { className: 'bar' }, grip, content);
  root.append(bar);
  document.body.append(host);
  makeDraggable(bar, grip);

  let counts = { events: 0, tasks: 0 };
  let busy = false;
  const notify = el('input', { type: 'checkbox' });

  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const countLabel = () =>
    [counts.events && plural(counts.events, 'event'), counts.tasks && plural(counts.tasks, 'task')]
      .filter(Boolean)
      .join(', ');

  async function run(label: string, work: (setLabel: (text: string) => void) => Promise<void>) {
    busy = true;
    const status = el('span', { textContent: label });
    content.replaceChildren(el('div', { className: 'row' }, status));
    try {
      await work((text) => (status.textContent = text));
    } catch (err) {
      showChoose(err instanceof Error ? err.message : String(err));
    } finally {
      busy = false;
    }
  }

  function showChoose(error?: string) {
    const action = el('select');
    for (const [group, specs, count] of [
      ['events', EVENT_ACTIONS, counts.events],
      ['tasks', TASK_ACTIONS, counts.tasks],
    ] as const) {
      if (!count) continue;
      const optgroup = el('optgroup', { label: group === 'events' ? 'Events' : 'Tasks' });
      for (const spec of specs) {
        optgroup.append(el('option', { value: `${group}:${spec.id}`, textContent: spec.label }));
      }
      action.append(optgroup);
    }

    const slot = el('span', { className: 'row' });
    let input: Field | undefined;
    const chosen = () => action.value.split(':') as [Group, string];
    const changed = () => handlers.inputChanged(...chosen(), input?.value() ?? '');
    const placeInput = () => {
      const [group, id] = chosen();
      const spec = (group === 'events' ? EVENT_ACTIONS : TASK_ACTIONS).find((s) => s.id === id)!;
      input = inputFor(spec.input);
      input?.onChange(changed);
      slot.replaceChildren(...(input ? [input.node] : []));
      changed();
    };
    action.addEventListener('change', placeInput);
    placeInput();

    const preview = el('button', { textContent: 'Preview' });
    preview.addEventListener('click', () => {
      const [group, id] = chosen();
      void run('Reading...', async () =>
        showPreview(await handlers.preview(group, id, input?.value() ?? '')),
      );
    });
    const clear = el('button', { className: 'text', textContent: 'Clear' });
    clear.addEventListener('click', () => handlers.clear());
    const all = el('button', {
      className: 'text',
      textContent: 'Select all visible',
      title: 'Every event and task on screen. Option+Shift+click selects a range.',
    });
    all.addEventListener('click', () => handlers.selectAll());

    content.replaceChildren(
      el(
        'div',
        { className: 'row' },
        el('span', { className: 'count', textContent: countLabel() }),
        all,
        clear,
      ),
      el('div', { className: 'row' }, action, slot, preview),
      ...(error ? [el('div', { className: 'msg error', textContent: error })] : []),
    );
  }

  function showPreview(view: PreviewView) {
    const apply = el('button', { textContent: 'Apply', disabled: !view.canApply });
    apply.addEventListener('click', () =>
      run('Applying...', async (setLabel) =>
        showDone(
          await handlers.apply(notify.checked, (finished, total) =>
            setLabel(`Applying ${finished}/${total}...`),
          ),
        ),
      ),
    );
    const back = el('button', { className: 'text', textContent: 'Back' });
    back.addEventListener('click', () => showChoose());

    content.replaceChildren(
      el(
        'div',
        { className: 'row' },
        el('span', { className: 'count', textContent: view.summary }),
        back,
        apply,
      ),
      el('label', { className: 'notify' }, notify, 'Email guests about the change'),
      ...(view.warning ? [el('div', { className: 'msg warn', textContent: view.warning })] : []),
      el(
        'ul',
        {},
        ...view.items.map((i) =>
          el(
            'li',
            {},
            el('span', { textContent: i.title || '(untitled)' }),
            el('span', { textContent: i.note }),
          ),
        ),
      ),
    );
  }

  function showDone(result: DoneView) {
    const close = el('button', { className: 'text', textContent: 'Close' });
    const retry = el('button', { textContent: `Retry ${result.retry} failed` });
    retry.addEventListener('click', () =>
      run('Retrying...', async (setLabel) =>
        showDone(
          await handlers.retry(notify.checked, (finished, total) =>
            setLabel(`Retrying ${finished}/${total}...`),
          ),
        ),
      ),
    );
    close.addEventListener('click', () => handlers.clear());
    const undo = el('button', { textContent: 'Undo' });
    undo.addEventListener('click', () =>
      run('Undoing...', async () => {
        const summary = await handlers.undo(notify.checked);
        content.replaceChildren(
          el(
            'div',
            { className: 'row' },
            el('span', { className: 'count', textContent: summary }),
            close,
          ),
        );
      }),
    );

    content.replaceChildren(
      el(
        'div',
        { className: 'row' },
        el('span', { className: 'count', textContent: result.summary }),
        close,
        ...(result.retry ? [retry] : []),
        ...(result.canUndo ? [undo] : []),
      ),
    );
  }

  host.hidden = true;
  return {
    // A new selection while showing a result or preview starts over.
    update(next: { events: number; tasks: number }) {
      counts = next;
      host.hidden = !(counts.events || counts.tasks);
      if (!host.hidden && !busy) showChoose();
    },
  };
}

const POSITION_KEY = 'gcal-bulk:bar-position';

// Drag by the grip; the spot is kept in this page's localStorage, clamped to
// the window, and a double-click on the grip puts the bar back at the bottom.
function makeDraggable(bar: HTMLElement, grip: HTMLElement) {
  const place = (left: number, top: number) => {
    const maxLeft = window.innerWidth - bar.offsetWidth;
    const maxTop = window.innerHeight - bar.offsetHeight;
    Object.assign(bar.style, {
      left: `${Math.max(0, Math.min(left, maxLeft))}px`,
      top: `${Math.max(0, Math.min(top, maxTop))}px`,
      bottom: 'auto',
      transform: 'none',
    });
  };

  try {
    const saved = JSON.parse(localStorage.getItem(POSITION_KEY) ?? 'null') as {
      left: number;
      top: number;
    } | null;
    if (saved) requestAnimationFrame(() => place(saved.left, saved.top));
  } catch {
    /* storage blocked or garbage: keep the default spot */
  }

  grip.addEventListener('pointerdown', (down) => {
    down.preventDefault();
    const start = bar.getBoundingClientRect();
    const dx = down.clientX - start.left;
    const dy = down.clientY - start.top;
    grip.setPointerCapture(down.pointerId);

    const move = (e: PointerEvent) => place(e.clientX - dx, e.clientY - dy);
    const up = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      const r = bar.getBoundingClientRect();
      try {
        localStorage.setItem(POSITION_KEY, JSON.stringify({ left: r.left, top: r.top }));
      } catch {
        /* not kept across reloads; the bar still moved */
      }
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
  });

  grip.addEventListener('dblclick', () => {
    for (const prop of ['left', 'top', 'bottom', 'transform']) bar.style.removeProperty(prop);
    try {
      localStorage.removeItem(POSITION_KEY);
    } catch {
      /* nothing saved to forget */
    }
  });
}
