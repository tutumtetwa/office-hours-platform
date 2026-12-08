// Slot dates and times are entered in the school's local time, but the server runs in UTC.
// Every "is this in the past?" check goes through here so both sides use the same clock.
const APP_TIMEZONE = process.env.APP_TIMEZONE || 'America/Chicago';

// Current date ("YYYY-MM-DD") and time ("HH:MM") in the app's time zone.
function nowLocal(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: APP_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(now).map((p) => [p.type, p.value])
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

// True if the slot (local date + start time) has already started.
function isPast(date, startTime, now = new Date()) {
  const cur = nowLocal(now);
  const t = String(startTime).slice(0, 5);
  return date < cur.date || (date === cur.date && t <= cur.time);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

// Validates one slot's date/start/end; returns an error message or null.
function slotError({ date, start_time, end_time }) {
  if (!DATE_RE.test(String(date || '')) || Number.isNaN(Date.parse(date))) return 'Date must look like 2026-01-31';
  if (!TIME_RE.test(String(start_time || '')) || !TIME_RE.test(String(end_time || ''))) return 'Times must look like 14:30';
  if (String(end_time).slice(0, 5) <= String(start_time).slice(0, 5)) return 'End time must be after the start time';
  return null;
}

module.exports = { APP_TIMEZONE, nowLocal, isPast, slotError };
