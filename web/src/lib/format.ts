const TZ = 'Europe/Amsterdam';
const eur = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
export const euro = (cents: number) => eur.format((cents ?? 0) / 100);

export const dateTime = (d: string | Date) => new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(d));
export const dateShort = (d: string | Date) => new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(d));
export const dateNumeric = (d: string | Date) => new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(d));
export const time = (d: string | Date) => new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(d));
export const relative = (d: string | Date) => {
  const diff = (Date.now() - new Date(d).getTime()) / 1000;
  if (diff < 60) return 'zojuist';
  if (diff < 3600) return `${Math.floor(diff / 60)} min geleden`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} uur geleden`;
  if (diff < 7 * 86400) return `${Math.floor(diff / 86400)} dagen geleden`;
  return dateShort(d);
};

export const DAYS = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];

export const formatPostcode = (pc: string) => { const s = pc.replace(/\s/g, '').toUpperCase(); return s.length === 6 ? `${s.slice(0, 4)} ${s.slice(4)}` : pc; };
export const isPostcode = (pc: string) => /^[1-9][0-9]{3}\s?[a-zA-Z]{2}$/.test(pc.trim());

/** Parse "12,50" or "12.50" euros to cents. */
export const toCents = (v: string) => {
  const n = Number(String(v).replace(/\s|€/g, '').replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
};
export const fromCents = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','));

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
