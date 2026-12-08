const { h, escapeDeep } = require('../utils/safe');
const { isPast, nowLocal, slotError } = require('../utils/time');

test('user text is HTML-escaped before it goes into an email', () => {
  expect(h('<a href="x">hi</a> & "you"')).toBe('&lt;a href=&quot;x&quot;&gt;hi&lt;/a&gt; &amp; &quot;you&quot;');
  expect(escapeDeep([{ first_name: '<b>Eve</b>', n: 3 }, 'ok'])).toEqual([{ first_name: '&lt;b&gt;Eve&lt;/b&gt;', n: 3 }, 'ok']);
});

test('"now" and "past" use the school time zone, not the server clock', () => {
  // 03:00 UTC on Jan 10 is still 21:00 on Jan 9 in Chicago
  const at = new Date('2026-01-10T03:00:00Z');
  expect(nowLocal(at)).toEqual({ date: '2026-01-09', time: '21:00' });
  expect(isPast('2026-01-09', '20:59', at)).toBe(true);
  expect(isPast('2026-01-09', '21:30', at)).toBe(false);   // a UTC clock would wrongly call this past
  expect(isPast('2026-01-10', '09:00', at)).toBe(false);
});

test('slot validation', () => {
  expect(slotError({ date: '2026-01-10', start_time: '10:00', end_time: '10:30' })).toBeNull();
  expect(slotError({ date: '2026-01-10', start_time: '10:30', end_time: '10:00' })).toMatch(/after/);
  expect(slotError({ date: 'tomorrow', start_time: '10:00', end_time: '10:30' })).toMatch(/Date/);
  expect(slotError({ date: '2026-01-10', start_time: '25:00', end_time: '26:00' })).toMatch(/Times/);
});
