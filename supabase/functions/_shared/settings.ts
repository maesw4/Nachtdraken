// Shop settings. Stored in business_settings (store, hours, loyalty, crm, homepage, legal),
// delivery_settings (single row) and email_automations. Missing values fall back to DEFAULT_SETTINGS.
import { pool, q, type Db } from './db.ts';
import { amsterdamParts } from './format.ts';

export interface DayHours { day: number; open: string; close: string; closed: boolean }

export interface Settings {
  store: {
    name: string; tagline: string; phone: string; whatsapp: string; email: string;
    street: string; postcode: string; city: string; kvk: string; btw: string;
  };
  hours: { days: DayHours[]; lastOrderMinutesBeforeClose: number };
  delivery: { originLat: number; originLng: number; freeDeliveryFromCents: number; outOfAreaMessage: string };
  // awardOn: when points of an order are credited — 'paid' (payment confirmed) or 'delivered'.
  loyalty: { enabled: boolean; welcomePoints: number; rewardReminderEnabled: boolean; awardOn: 'paid' | 'delivered' };
  crm: { vipSpentCents: number; vipOrders: number; inactiveDays: number; newDays: number; highSpendAovCents: number };
  homepage: {
    heroTitle: string; heroSubtitle: string; featuredProductIds: string[];
    showDeals: boolean; showBundles: boolean; showNew: boolean; showReviews: boolean; announcement: string;
  };
  legal: { alcoholSalesEnabled: boolean; alcoholLicence: string };
  automations: { abandonedCartHours: number; reactivationDays: number; birthdayEnabled: boolean };
}

export const DEFAULT_SETTINGS: Settings = {
  store: { name: 'Nachtdraken', tagline: 'Open als de rest dicht is', phone: '', whatsapp: '', email: '', street: '', postcode: '', city: '', kvk: '', btw: '' },
  hours: {
    days: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '18:00', close: day === 5 || day === 6 ? '05:00' : '04:00', closed: false })),
    lastOrderMinutesBeforeClose: 15,
  },
  delivery: { originLat: 52.3676, originLng: 4.9041, freeDeliveryFromCents: 3500, outOfAreaMessage: 'We bezorgen nog niet op dit adres. We breiden ons gebied regelmatig uit!' },
  loyalty: { enabled: true, welcomePoints: 25, rewardReminderEnabled: true, awardOn: 'paid' },
  crm: { vipSpentCents: 25000, vipOrders: 10, inactiveDays: 45, newDays: 30, highSpendAovCents: 4000 },
  homepage: {
    heroTitle: 'De nachtwinkel die naar jóu komt.',
    heroSubtitle: 'Snacks, drinken, boodschappen en meer — binnen ±30 minuten aan de deur. Elke avond tot diep in de nacht.',
    featuredProductIds: [], showDeals: true, showBundles: true, showNew: true, showReviews: true, announcement: '',
  },
  legal: { alcoholSalesEnabled: false, alcoholLicence: '' },
  automations: { abandonedCartHours: 2, reactivationDays: 45, birthdayEnabled: false },
};

const KV_KEYS = ['store', 'hours', 'loyalty', 'crm', 'homepage', 'legal'] as const;

function merge<T>(base: T, over: any): T {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return (over ?? base) as T;
  const out: any = { ...base };
  for (const k of Object.keys(base as any)) if (over && k in over) out[k] = merge((base as any)[k], over[k]);
  return out;
}

let cache: { at: number; value: Settings } | null = null;

export async function getSettings(db: Db = pool): Promise<Settings> {
  if (cache && Date.now() - cache.at < 5000 && db === pool) return cache.value;
  const raw: any = {};
  for (const r of await q<{ key: string; value: any }>(`select key, value from public.business_settings`, [], db)) raw[r.key] = r.value;
  const d = (await q<any>(`select * from public.delivery_settings where id = 1`, [], db))[0];
  if (d) raw.delivery = { originLat: Number(d.origin_lat), originLng: Number(d.origin_lng), freeDeliveryFromCents: d.free_delivery_from_cents, outOfAreaMessage: d.out_of_area_message };
  const autos = await q<any>(`select key, enabled, delay_hours, config from public.email_automations`, [], db);
  const a = Object.fromEntries(autos.map((x) => [x.key, x]));
  raw.automations = {
    abandonedCartHours: a.abandoned_cart?.delay_hours ?? undefined,
    reactivationDays: a.reactivation?.config?.days ?? undefined,
    birthdayEnabled: a.birthday?.enabled ?? undefined,
  };
  for (const k of Object.keys(raw.automations)) if (raw.automations[k] === undefined) delete raw.automations[k];
  const value = merge(DEFAULT_SETTINGS, raw);
  if (db === pool) cache = { at: Date.now(), value };
  return value;
}

export async function saveSettingsSection(key: keyof Settings, value: any, userId: string | null, db: Db = pool) {
  if ((KV_KEYS as readonly string[]).includes(key)) {
    await q(`insert into public.business_settings (key, value, updated_by) values ($1, $2, $3)
             on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by`, [key, JSON.stringify(value), userId], db);
  } else if (key === 'delivery') {
    await q(`insert into public.delivery_settings (id, origin_lat, origin_lng, free_delivery_from_cents, out_of_area_message) values (1, $1, $2, $3, $4)
             on conflict (id) do update set origin_lat = excluded.origin_lat, origin_lng = excluded.origin_lng,
               free_delivery_from_cents = excluded.free_delivery_from_cents, out_of_area_message = excluded.out_of_area_message`,
      [value.originLat, value.originLng, value.freeDeliveryFromCents, value.outOfAreaMessage], db);
  } else if (key === 'automations') {
    await q(`update public.email_automations set delay_hours = $1 where key = 'abandoned_cart'`, [value.abandonedCartHours], db);
    await q(`update public.email_automations set config = jsonb_set(config, '{days}', to_jsonb($1::int)) where key = 'reactivation'`, [value.reactivationDays], db);
    await q(`update public.email_automations set enabled = $1 where key = 'birthday'`, [value.birthdayEnabled], db);
  }
  cache = null;
}

const toMin = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h! * 60 + m!; };

/** Is the shop accepting orders right now (Europe/Amsterdam)? Handles opening windows past midnight. */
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
  const open = check(byDay(weekday), 0) ?? check(byDay(weekday - 1), 1440);
  let nextOpen: { day: number; time: string } | null = null;
  if (!open) {
    for (let i = 0; i < 8; i++) {
      const d = byDay(weekday + i);
      if (d && !d.closed && (i > 0 || toMin(d.open) > minutes)) { nextOpen = { day: (weekday + i) % 7, time: d.open }; break; }
    }
  }
  return { open: !!open, closesAt: open?.closesAt ?? null, nextOpen };
}
