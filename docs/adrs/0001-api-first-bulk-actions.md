# [ADR gcal-bulk - 0001]: Bulk actions through Google's APIs, signed in with the page's session

> Date: 2026/11/08
>
> Authors: `Marcos Ferreira`
>
> Status: Accepted. Auth proven for Calendar and Tasks; phase 1 done, v0.1 (phase 2) in progress.

## Context

Google Calendar does one event at a time. Cleaning up a week means clicking through the same dialog over and over: deleting a batch of events, declining a run of meetings, moving a block of events an hour later, pushing every open task to next week.

This started as a question of folding it into `milheiro` as a multi-extension repo. It stays separate: milheiro is LATAM-specific end to end (host permissions, Safari app, brew cask, Akamai drift CI), and the shared tooling (`wxt-module-safari-*`, `@wxt-dev/auto-icons`) already lives on npm. Revisit at a third extension or the first real shared code.

## Decision

**Do the work through Google's APIs, never by driving the GCal DOM, and authenticate with the session the calendar.google.com tab already has.** The DOM is for selection only. Clicking through Google's UI breaks on every redesign; an API changes far less often.

No OAuth: no Google Cloud project, no consent screen, no pinned extension key, no Workspace allowlisting. The calls run from a content script on calendar.google.com, because the signature covers the origin and Google checks the `Origin` header.

### Auth

`Authorization: SAPISIDHASH <ts>_<sha1("<ts> <SAPISID> https://calendar.google.com")>`, with `SAPISID` (or `__Secure-3PAPISID`) read from `document.cookie`, plus `X-Goog-AuthUser: 0` and `credentials: 'include'`. The same scheme Google's own web clients use; BasedHardware/omi reads calendars with it (`desktop/macos/Desktop/Sources/CalendarReaderService.swift`).

The API key comes from the page at runtime (an `AIza...` string in its HTML; several are present and only one is enabled for Calendar), falling back to the public calendar-embed key `AIzaSyBNlYH01_9Hc5S1J9vuFmu2nUqBZJNAXxs`, which also works. Never hardcode the page's own key. The key sits in an unnamed array, so the extension tries every candidate against a cheap call and keeps the first that answers.

Tasks also needs the gaia user id, read from `window.WIZ_global_data.CTox0e`, and the client build label, the `calendar.web_<date>.<n>_p0` string in the page's HTML. The label changes with every Calendar deploy; a stale one was still accepted days later, but it is read at runtime anyway.

### Calendar: public REST API on another host

`https://clients6.google.com/calendar/v3/...` is the documented Calendar v3 API, same paths and JSON, so `events.list`/`patch`/`delete` follow the public reference.

### Tasks: Google's internal sync API

The public Tasks API rejects the session (400 on `tasks.clients6` and `clients6`). Calendar's Tasks panel talks to `https://tasks-pa.clients6.google.com/$rpc/google.internal.tasks.v1.TasksApiService/Sync` instead, in JSPB (`Content-Type: application/json+protobuf`, positional arrays, no field names), with `X-Goog-Api-Key` and `X-User-Agent: grpc-web-javascript/0.1`.

- **Request:** `[[null, [<since>, null, [[<ops>, []]]]], null, [null, [<gaia user id>]], null, [<random 16-char id>, [null, 4, "<client build label>", "prod-00-us.web", 3, 5, 2, null, 1]], []]`.
- **`since`** is a sync token `[seconds, nanos]`: the server returns everything changed after it, plus a new token at `response[2][0]`. Leaving the token out of that shape is a 500, and `[0, 0]` is a 400.
- **Full read:** with no local cache the web client sends, instead of the token and ops, a fixed query of seven blocks (`fullReadBody` in `utils/tasks-pa.ts`). It returns every list and task, completed ones included, in the same response shape, plus a token for later deltas. A normal reload never shows it, because Calendar keeps tasks in its own local cache and only asks for deltas; it was captured from an incognito window.
- **Task entity** in responses: `[id, [completed, title, null, [y, m, d]], [updated], listId, null, null, null, [null, "<version>"], [[null, [y, m, d], null, <tz>, null, ["<local midnight epoch>"]]], ...]`.
- **Changing the date** is two ops, both type `3` on the task id: one with field mask `[2, 3, 19, 4]` and `[null, title, null, [y, m, d]]` carrying the task's current version, one (`[1, 1]`) with the scheduled slot `[[null, [1]], [[null, [y, m, d], null, <tz>, null, [<local midnight epoch>]]]]`. Shapes and null padding copied from a captured session.

### Rules the event actions must follow

- **Ownership.** Only reschedule events where `organizer.self` or `guestsCanModify`; otherwise the edit only touches my copy. Skip the rest and say so, never fail silently. Color and busy/free are the exception: they live on each person's own copy, so they are set on any event, flights and invites included. Visibility is the event's and follows the ownership rule.
- **Rate limits.** Each event is its own request; batching would not help, as Google counts a batch of n as n. Three requests run at once, a `rateLimitExceeded` (403 or 429) is retried with exponential backoff (2^n s plus up to 1 s of jitter, four times), and what still fails can be sent again on its own, joining the same undo.
- **Recurring events.** Ask whether to move the instance (creates an exception) or the series (`recurringEventId`).
- **Wall-clock shifts.** Send `dateTime` without an offset plus `timeZone`, and let Google resolve DST. "+1h" means one hour later on the clock, not 3600 seconds.
- **All-day events** only take day shifts.
- **Notifications.** `sendUpdates` is asked, not defaulted to `all`: moving 15 meetings would otherwise send 15 emails to everyone.
- **Decline** patches my own `attendees[].responseStatus`; the PATCH replaces the whole `attendees` array, so send it back complete.
- **Preview, then apply, then undo.** Every bulk action shows what it will change before changing it, and keeps what it overwrote so one button reverts it, for as long as the Calendar tab stays open. The undo log survives a partial failure.

## Evidence

Run from the Chrome console on calendar.google.com, signed in to a Google Workspace account, 2026/11/05-08:

| Call                                                          | Result                                                                                                                 |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Calendar `events.list` via `clients6`, page key and embed key | 200; three other page keys 403 "blocked"                                                                               |
| Calendar `events.insert`, `patch` (+1h), `delete`             | 200, 200, 204                                                                                                          |
| Public Tasks API via `tasks.clients6` and `clients6`          | 400                                                                                                                    |
| `tasks-pa` Sync read with a captured sync token               | 200, 4.4KB of tasks                                                                                                    |
| `tasks-pa` Sync, date change ops on a test task               | 200; re-read shows `[2026,11,8]` -> `[2026,11,15]`                                                                     |
| `tasks-pa` full read, captured on a cold start, then by hand  | 200, 263 tasks in 1 list, 93 open, both ways                                                                           |
| Grid `data-eventid` vs `events.list` over four weeks          | events: base64url of `<eventId> <calendarId>`, 49 decoded ids matched, 0 raw; tasks: `tasks_<taskId>`, same id as Sync |

Safari: the Tasks read came back 403 on every variant, and console logs were hidden there, so Safari is unverified.

## Open questions

- **Safari 403** on Tasks.

## Phases

1. **Session layer** in a content script: SAPISIDHASH, key and user discovery, the JSPB codec for Sync. Task moves go in one Sync, after a fresh full read that skips tasks changed since the preview, and undo is the same moves sent back reversed. The first feature on it, moving every open task to next week from the toolbar popup, ran for real on 2026/11/08; it was removed once tasks could be picked in the grid, and the popup now only explains how to select. With it went the extension's last permission (`storage`).
2. **v0.1, everything else**, in steps that each pass `npm run check` before the next:
   - **2a. Event rules** as pure patch builders (`utils/events.ts`): shift (relative, wall clock), start at HH:MM, set duration, RSVP (decline/accept/maybe, with comment), retitle (prefix or find/replace), append description, color, busy/free, visibility, add/remove guests, and the inverse patch for undo. Done.
   - **2b. Calendar client**: get/patch/delete/move over `clients6` with the shared signing; Tasks picked in the grid move a week or to a date. Built. Tasks complete and delete wait for a console spike: their captured ops also carry the list's version, which the codec does not track yet.
   - **2c. UI inside Calendar**: Option+click on an event or task toggles it (from its `data-eventid`, decoded by `utils/grid.ts`), Option+Shift+click selects the range from the last one in page order, "Select all visible" takes everything on screen, Esc clears, and selected blocks get an outline; picking a color tints them before it is applied; blocks on calendars I can't edit, appointment-schedule slots (`appt_...`) and working locations (`_WL_...`) are not selectable. A bar in a shadow root has every action, preview before apply, an "email guests" switch that is off by default, and one-click undo (deletes excepted). Recurring events act on the instance shown; whole-series edits come later.
   - **Why Option+click, not checkboxes in the grid.** A checkbox inside every block meant our nodes and listeners in Calendar's DOM on every redraw and in the path of every click: on busy weeks clicks felt wrong and the page hiccuped, and Calendar draws an aria-hidden second copy of many blocks that needed special handling. With Option+click nothing in Calendar's DOM changes until something is selected, plain clicks never reach the extension, and the page is only watched while a selection needs its outline repainted.
   - **2d. README with install steps and screenshots.** The repo goes public here (infra2 #46, push, site entry), not before.
3. **Later, if missed in use**: a `freebusy.query` conflict check on shifts, duplicate, reminders.

## Consequences

- Undocumented auth, and for Tasks an internal API: a Google deploy can break either without notice. Calendar is the safer half (public v3 shapes); the Tasks codec is the first thing to check when something fails, and its fixtures come from real captures.
- Works on a Workspace account with no admin involvement, because it is the user acting through their own session.
- Nothing to configure per machine: a plain `npm run build` is installable.
