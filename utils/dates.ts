// Calendar dates as 'YYYY-MM-DD' strings, with arithmetic done in UTC so a
// date never drifts across a DST change in the runtime's own zone.

export function addDays(date: string, days: number): string {
  const ms = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

export type YMD = [year: number, month: number, day: number];

function offsetMinutes(instant: number, timeZone: string): number {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(instant)
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = name?.match(/([+-])(\d{2}):(\d{2})/);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0; // "GMT" alone is UTC
}

// Epoch seconds of 00:00 on that date in that zone. Resolves the offset twice
// so a DST change on that same day lands on the offset midnight really has.
export function localMidnightEpoch([y, m, d]: YMD, timeZone: string): number {
  const utcMidnight = Date.UTC(y, m - 1, d);
  let t = utcMidnight - offsetMinutes(utcMidnight, timeZone) * 60_000;
  t = utcMidnight - offsetMinutes(t, timeZone) * 60_000;
  return t / 1000;
}

export function toYMD(date: string): YMD {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`Not a YYYY-MM-DD date: ${date}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function fromYMD([y, m, d]: YMD): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Wall-clock time ('YYYY-MM-DDTHH:MM:SS', no offset) of an instant in a zone.
// Event shifts are done on these and sent with a timeZone, so Google resolves
// DST: "+1 day" keeps 09:00 at 09:00 across a clock change.
export function wallClock(instant: string, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(instant))
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export function addWallMinutes(wall: string, minutes: number): string {
  return new Date(Date.parse(`${wall}Z`) + minutes * 60_000).toISOString().slice(0, 19);
}

export function wallMinutesBetween(from: string, to: string): number {
  return (Date.parse(`${to}Z`) - Date.parse(`${from}Z`)) / 60_000;
}
