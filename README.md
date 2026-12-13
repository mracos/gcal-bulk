# GCal Bulk

Bulk actions for Google Calendar and Google Tasks, from inside Calendar itself.
Select events and tasks on the grid, pick an action, preview it, apply it, and
undo it if it was not what you wanted.

Unofficial; not affiliated with Google.

| Select                                               | Preview                                                  | Color, tinted live                             |
| ---------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------- |
| ![Four events selected](docs/screenshots/select.png) | ![Moving them a day later](docs/screenshots/preview.png) | ![Picking a color](docs/screenshots/color.png) |

Screenshots from a demo calendar, not a real account.

## Using it

- In Google Calendar, **Option+click** events or tasks to select them
  (Alt+click on Windows and Linux).
- **Option+Shift+click** selects a range; the bar can also select everything
  visible.
- Pick an action in the floating bar (drag it anywhere), **Preview**, then
  **Apply**. **Undo** puts everything back; failed writes can be retried.
- **Esc** clears the selection.

### Events

Move by a relative amount (wall clock, so DST stays right), start at a time, set
the duration, accept, decline (with an optional comment) or maybe, delete, add a
title prefix, replace in titles, append to the description, color, show as
busy or free, visibility, add or remove guests, and move to another calendar.

### Tasks

Move a week later, or to a date.

## How it works

No OAuth and no server. The content script calls Google's APIs from the
Calendar tab, signed with that tab's own session, the same way Calendar's own
page does. Events go through the Calendar API; tasks go through the internal
endpoint Calendar uses for Tasks, which is not a public API and may change
without notice. Nothing leaves your browser except the calls to Google.

Design notes and evidence: [docs/adrs/0001-api-first-bulk-actions.md](docs/adrs/0001-api-first-bulk-actions.md).

Chrome only for now: Safari answered the Tasks calls with 403s.

## Install

Every build on `main` is a GitHub release with a zip.

1. Download `gcal-bulk-*-chrome.zip` from the latest
   [release](https://github.com/mracos/gcal-bulk/releases) and unzip it.
2. `chrome://extensions`, turn on **Developer mode**, **Load unpacked**, pick
   the unzipped folder.

## Development

```sh
npm ci
npm run dev     # dev server; load .output/gcal-bulk-dev unpacked once
npm run watch   # or: rebuild .output/gcal-bulk on every change, no server
npm run check   # format + lint + typecheck + tests
```

The dev build keeps working with the dev server stopped
([wxt-module-dev-fallback](https://github.com/mracos/wxt-module-dev-fallback)),
and the popup's **Reload extension and Calendar** picks up a new build.

## License

MIT
