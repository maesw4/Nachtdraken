// Pure-function tests (no database needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePostcode, euro } from '../src/lib/format.js';
import { DEFAULT_SETTINGS, openingState, type Settings } from '../src/services/settings.js';
import { ageOn } from '../src/services/orders.js';
import { segmentsFor } from '../src/services/crm.js';
import { renderBody } from '../src/services/email.js';
import { haversineM } from '../src/services/delivery.js';

test('normalizePostcode accepts Dutch formats and rejects invalid ones', () => {
  assert.equal(normalizePostcode('1012 ab'), '1012AB');
  assert.equal(normalizePostcode('1012AB'), '1012AB');
  assert.equal(normalizePostcode('0123 AB'), null);
  assert.equal(normalizePostcode('1012 SS'), null);
  assert.equal(normalizePostcode('12345'), null);
});

test('euro formats cents the Dutch way', () => {
  assert.match(euro(123456), /€\s?1\.234,56/);
});

// Amsterdam is UTC+1 in December.
const at = (isoUtc: string) => new Date(isoUtc);
const hours = (days: Settings['hours']['days'], cutoff = 15): Settings => ({ ...DEFAULT_SETTINGS, hours: { days, lastOrderMinutesBeforeClose: cutoff } });
const nightly = hours([0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '18:00', close: '04:00', closed: false })));

test('openingState handles opening hours past midnight', () => {
  // Tue 8 Dec 2026 13:00 Amsterdam → closed, opens 18:00 today
  let s = openingState(nightly, at('2026-12-08T12:00:00Z'));
  assert.equal(s.open, false);
  assert.deepEqual(s.nextOpen, { day: 2, time: '18:00' });
  // Tue 22:00 → open
  assert.equal(openingState(nightly, at('2026-12-08T21:00:00Z')).open, true);
  // Wed 02:30 → still open from Tuesday's window
  s = openingState(nightly, at('2026-12-09T01:30:00Z'));
  assert.equal(s.open, true);
  assert.equal(s.closesAt, '04:00');
  // Wed 03:50 → past last-order cut-off (15 min before 04:00)
  assert.equal(openingState(nightly, at('2026-12-09T02:50:00Z')).open, false);
});

test('openingState respects closed days, including their after-midnight tail', () => {
  const days = nightly.hours.days.map((d) => (d.day === 1 ? { ...d, closed: true } : d)); // Monday closed
  const s = hours(days);
  assert.equal(openingState(s, at('2026-12-07T21:00:00Z')).open, false); // Mon 22:00
  assert.equal(openingState(s, at('2026-12-08T01:00:00Z')).open, false); // Tue 02:00 (Monday's night)
  assert.equal(openingState(s, at('2026-12-07T01:00:00Z')).open, true); // Mon 02:00 (Sunday's night)
});

test('ageOn computes age on a given date (birthday edge)', () => {
  assert.equal(ageOn('2008-12-09', '2026-12-08'), 17);
  assert.equal(ageOn('2008-12-08', '2026-12-08'), 18);
  assert.equal(ageOn('2008-02-29', '2026-02-28'), 17);
});

test('segmentsFor classifies customers', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  const day = 86400_000;
  const iso = (daysAgo: number) => new Date(now.getTime() - daysAgo * day).toISOString();
  assert.deepEqual(segmentsFor({ order_count: 0, total_spent_cents: 0, last_order_at: null, first_order_at: null }, DEFAULT_SETTINGS, now), ['geen_bestelling']);
  assert.deepEqual(segmentsFor({ order_count: 1, total_spent_cents: 1500, last_order_at: iso(2), first_order_at: iso(2) }, DEFAULT_SETTINGS, now), ['nieuw']);
  const vip = segmentsFor({ order_count: 12, total_spent_cents: 60000, last_order_at: iso(100), first_order_at: iso(400) }, DEFAULT_SETTINGS, now);
  assert.ok(vip.includes('vip') && vip.includes('terugkerend') && vip.includes('grote_besteder') && vip.includes('inactief'));
});

test('renderBody escapes variables but not trusted raw HTML', () => {
  const { html } = renderBody('Hoi {{naam}},\n\n{{tabel}}\n\n[[Bekijk|https://nachtdraken.nl/x]]', { naam: '<script>x</script>' }, { tabel: '<table></table>' });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<table></table>'));
  assert.ok(html.includes('href="https://nachtdraken.nl/x"'));
});

test('haversine distance Dam → Centraal ≈ 900 m', () => {
  const d = haversineM({ lat: 52.3731, lng: 4.8926 }, { lat: 52.3791, lng: 4.9003 });
  assert.ok(d > 750 && d < 1000, String(d));
});
