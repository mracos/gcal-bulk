import { browser, defineContentScript } from '#imports';
import { tasksClient } from '@/utils/tasks-client';
import { calendarClient, type CalendarClient } from '@/utils/calendar-client';
import { readPageContext } from '@/utils/session';
import { randomId } from '@/utils/tasks-pa';
import { startGridSelection, type Selection } from '@/utils/ui/grid-select';
import { mountBar } from '@/utils/ui/bar';
import { createController } from '@/utils/ui/controller';
import { RELOADING, reloadWhenExtensionGoes } from '@/utils/reload';

// Runs the Google calls from inside the calendar tab: they are signed with
// this tab's session, and Google checks the request comes from this origin.
export default defineContentScript({
  matches: ['https://calendar.google.com/*'],
  // Before Calendar's own scripts, so our Option+click listeners on window are
  // registered, and run, ahead of Calendar's.
  runAt: 'document_start',

  main() {
    // "loading" means we run ahead of Calendar's scripts, which Option+click
    // relies on; anything later and Calendar may catch the click first.
    console.info(
      `[gcal-bulk] content script ${browser.runtime.getManifest().version} loaded (page ${document.readyState})`,
    );
    const page = {
      cookie: () => document.cookie,
      origin: location.origin,
      fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
      nowMs: Date.now,
    };
    const html = () => document.documentElement.innerHTML;
    const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

    let tasksApi: ReturnType<typeof tasksClient> | undefined;
    const tasks = () => (tasksApi ??= tasksClient({ ...page, html: html(), newId: randomId }));
    let calendarApi: CalendarClient | undefined;
    const calendar = () =>
      (calendarApi ??= calendarClient({
        ...page,
        keyCandidates: readPageContext(html()).keyCandidates,
      }));

    let selection: Selection = new Map();
    let bar: ReturnType<typeof mountBar> | undefined;
    const grid = startGridSelection((next) => {
      selection = next;
      const items = [...next.values()];
      bar?.update({
        events: items.filter((i) => i.kind === 'event').length,
        tasks: items.filter((i) => i.kind === 'task').length,
      });
    });

    // The bar needs a <body>, which document_start comes before.
    const mount = () => {
      bar = mountBar(
        createController({
          calendar,
          tasks,
          selection: () => selection.values(),
          clearSelection: () => grid.clear(),
          selectAll: () => grid.selectAll(),
          markBusy: (matches, on) => grid.markBusy(matches, on),
          tint: (color) => grid.tint(color),
          timeZone,
          nowMs: Date.now,
          newId: randomId,
        }),
      );
    };
    if (document.body) mount();
    else document.addEventListener('DOMContentLoaded', mount, { once: true });

    // The popup's Reload: reload this tab once the extension has reloaded.
    browser.runtime.onMessage.addListener((message: { type?: string }) => {
      if (message?.type !== RELOADING) return;
      reloadWhenExtensionGoes(
        () => browser.runtime,
        () => location.reload(),
      );
    });
  },
});
