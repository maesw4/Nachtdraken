import { q, type Db, pool } from '../db.js';
import { amsterdamParts } from '../lib/format.js';

export interface DayHours { day: number; open: string; close: string; closed: boolean }

export interface Settings {
  store: {
    name: string; tagline: string; phone: string; whatsapp: string; email: string;
    street: string; postcode: string; city: string; kvk: string; btw: string;
  };
  hours: { days: DayHours[]; lastOrderMinutesBeforeClose: number };
  delivery: {
    originLat: number; originLng: number; freeDeliveryFromCents: number;
    outOfAreaMessage: string;
  };
  loyalty: { enabled: boolean; welcomePoints: number; rewardReminderEnabled: boolean };
  crm: { vipSpentCents: number; vipOrders: number; inactiveDays: number; newDays: number; highSpendAovCents: number };
  homepage: {
    heroTitle: string; heroSubtitle: string; featuredProductIds: string[];
    showDeals: boolean; showBundles: boolean; showNew: boolean; showReviews: boolean;
    announcement: string;
  };
  legal: {
    // Alcohol may only be sold with the correct licence + documented age-verification procedure.
    alcoholSalesEnabled: boolean; alcoholLicence: string;
  };
  automations: { abandonedCartHours: number; reactivationDays: number; birthdayEnabled: boolean };
}

export const DEFAULT_SETTINGS: Settings = {
  store: {
    name: 'Nachtdraken', tagline: 'Open als de rest dicht is',
    phone: '+31 20 123 4567', whatsapp: '', email: 'hallo@nachtdraken.nl',
    street: 'Voorbeeldstraat 1', postcode: '1012 AB', city: 'Amsterdam', kvk: '', btw: '',
  },
  hours: {
    days: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
      day, open: '18:00', close: day === 5 || day === 6 ? '05:00' : '04:00', closed: false,
    })),
    lastOrderMinutesBeforeClose: 15,
  },
  delivery: {
    originLat: 52.3676, originLng: 4.9041, freeDeliveryFromCents: 3500,
    outOfAreaMessage: 'We bezorgen nog niet op dit adres. We breiden ons gebied regelmatig uit!',
  },
  loyalty: { enabled: true, welcomePoints: 25, rewardReminderEnabled: true },
  crm: { vipSpentCents: 25000, vipOrders: 10, inactiveDays: 45, newDays: 30, highSpendAovCents: 4000 },
  homepage: {
    heroTitle: 'De nachtwinkel die naar jóu komt.',
    heroSubtitle: 'Snacks, drinken, boodschappen en meer — binnen ±30 minuten aan de deur. Elke avond tot diep in de nacht.',
    featuredProductIds: [], showDeals: true, showBundles: true, showNew: true, showReviews: true,
    announcement: '',
  },
  legal: { alcoholSalesEnabled: false, alcoholLicence: '' },
  automations: { abandonedCartHours: 2, reactivationDays: 45, birthdayEnabled: false },
};

let cache: { at: number; value: Settings } | null = null;

function merge<T>(base: T, over: any): T {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return (over ?? base) as T;
  const out: any = { ...base };
  for (const k of Object.keys(base as any)) if (over && k in over) out[k] = merge((base as any)[k], over[k]);
  return out;
}

export async function getSettings(db: Db = pool): Promise<Settings> {
  if (cache && Date.now() - cache.at < 5000 && db === pool) return cache.value;
  const rows = await q<{ key: string; value: any }>('SELECT key, value FROM settings', [], db);
  const raw: any = {};
  for (const r of rows) raw[r.key] = r.value;
  const value = merge(DEFAULT_SETTINGS, raw);
  if (db === pool) cache = { at: Date.now(), value };
  return value;
}

export async function saveSettingsSection(key: keyof Settings, value: unknown, db: Db = pool) {
  await q(`INSERT INTO settings(key, value, updated_at) VALUES ($1, $2, now())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [key, JSON.stringify(value)], db);
  cache = null;
}

const toMin = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h! * 60 + m!; };

/** Is the shop accepting orders right now (Europe/Amsterdam)? Handles windows past midnight. */
export function openingState(s: Settings, now = new Date()) {
  const { weekday, minutes } = amsterdamParts(now);
  const cutoff = s.hours.lastOrderMinutesBeforeClose;
  const byDay = (d: number) => s.hours.days.find((x) => x.day === ((d + 7) % 7));
  const check = (d: DayHours | undefined, offset: number) => {
    if (!d || d.closed) return null;
    const open = toMin(d.open);
    let close = toMin(d.close);
    if (close <= open) close += 1440;
    const t = minutes + offset;
    if (t >= open && t < close - cutoff) return { closesAt: d.close };
    return null;
  };
  const today = check(byDay(weekday), 0);
  const fromYesterday = check(byDay(weekday - 1), 1440);
  const open = today ?? fromYesterday;
  // Next opening moment for the "we openen om …" message
  let nextOpen: { day: number; time: string } | null = null;
  if (!open) {
    for (let i = 0; i < 8; i++) {
      const d = byDay(weekday + i);
      if (d && !d.closed && (i > 0 || toMin(d.open) > minutes)) { nextOpen = { day: (weekday + i) % 7, time: d.open }; break; }
    }
  }
  return { open: !!open, closesAt: open?.closesAt ?? null, nextOpen };
}
