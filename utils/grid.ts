// What a block in Calendar's grid points to, from its data-eventid: events
// carry base64url("<eventId> <calendarId>"), tasks carry "tasks_<taskId>".
// Other extensions have read this attribute since 2022; see the ADR.

export type GridItem =
  { kind: 'event'; eventId: string; calendarId: string } | { kind: 'task'; taskId: string };

// Appointment schedule slots (booking pages) and working-location blocks
// (_WL_<epoch ms>) are not events to act on.
export const isAppointmentSlot = (attr: string) => attr.startsWith('appt_');
export const isWorkingLocation = (attr: string) => attr.startsWith('_WL_');

export function parseGridId(attr: string): GridItem | undefined {
  if (isAppointmentSlot(attr) || isWorkingLocation(attr)) return undefined;
  if (attr.startsWith('tasks_')) {
    const taskId = attr.slice('tasks_'.length);
    return taskId ? { kind: 'task', taskId } : undefined;
  }

  let decoded: string;
  try {
    decoded = atob(attr.replace(/-/g, '+').replace(/_/g, '/'));
  } catch {
    return undefined; // not base64: some other kind of block
  }
  const [eventId, calendarId] = decoded.split(' ');
  // Event ids are base32hex, with a leading _ on some (e.g. _e1m7asj9c4m...);
  // a recurring instance adds _YYYYMMDD[THHMMSSZ], and holiday calendars
  // prefix the date instead (20261123_9tm...).
  if (!eventId || !calendarId || !/^_?[a-v0-9]+(_[a-v0-9]+)?(_\d{8}(T\d{6}Z)?)?$/.test(eventId)) {
    return undefined;
  }
  return { kind: 'event', eventId, calendarId };
}
