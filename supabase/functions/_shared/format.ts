// Dutch formatting helpers (server side: e-mails, order numbers, opening hours).
const eur = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
export const euro = (cents: number) => eur.format(cents / 100);

const dt = new Intl.DateTimeFormat('nl-NL', { timeZone: 'Europe/Amsterdam', dateStyle: 'long', timeStyle: 'short' });
const tOnly = new Intl.DateTimeFormat('nl-NL', { timeZone: 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit' });
export const dateTime = (d: Date | string) => dt.format(new Date(d));
export const timeOnly = (d: Date | string) => tOnly.format(new Date(d));

/** Weekday (0=zondag), minutes since midnight and YYYY-MM-DD in Europe/Amsterdam. */
export function amsterdamParts(d = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Amsterdam', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { weekday, minutes: Number(get('hour')) * 60 + Number(get('minute')), ymd: `${get('year')}-${get('month')}-${get('day')}` };
}

/** Validates a Dutch postcode and returns it as '1234AB', or null. */
export function normalizePostcode(pc: string): string | null {
  const s = (pc ?? '').replace(/\s+/g, '').toUpperCase();
  if (!/^[1-9][0-9]{3}[A-Z]{2}$/.test(s)) return null;
  if (/(SA|SD|SS)$/.test(s)) return null; // letter combinations not issued by PostNL
  return s;
}
export const displayPostcode = (pc: string) => `${pc.slice(0, 4)} ${pc.slice(4)}`;

export function slugify(s: string) {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
}

const HTML_ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string) => String(s).replace(/[&<>"']/g, (c) => HTML_ESC[c]!);
