// Delivery-area detection: PDOK Locatieserver (Dutch government geocoder, free, no API key)
// + distance rings around the shop + PC4 allow/deny overrides.
import { q, type Db, pool } from './db.ts';
import { badRequest } from './errors.ts';
import { normalizePostcode } from './format.ts';
import { getSettings } from './settings.ts';

const PDOK = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1';
const cache = new Map<string, { at: number; value: any }>();

async function pdok(path: string): Promise<any[]> {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < 24 * 3600_000) return hit.value;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch(`${PDOK}/${path}`, { signal: ctrl.signal, headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`PDOK ${r.status}`);
    const docs = (await r.json())?.response?.docs ?? [];
    cache.set(path, { at: Date.now(), value: docs });
    if (cache.size > 5000) cache.delete(cache.keys().next().value!);
    return docs;
  } finally {
    clearTimeout(timer);
  }
}

function parsePoint(p: string | undefined): { lat: number; lng: number } | null {
  const m = /POINT\(([-\d.]+) ([-\d.]+)\)/.exec(p ?? '');
  return m ? { lng: Number(m[1]), lat: Number(m[2]) } : null;
}

export function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

export interface ResolvedAddress {
  postcode: string; houseNumber: string; addition: string; street: string; city: string; lat: number; lng: number;
}

export class GeocoderUnavailable extends Error {}

/** Exact address lookup on postcode + huisnummer (+ toevoeging). Returns null when it does not exist. */
export async function lookupAddress(postcodeIn: string, houseNumberIn: string, additionIn = ''): Promise<ResolvedAddress | null> {
  const postcode = normalizePostcode(postcodeIn);
  if (!postcode) throw badRequest('Vul een geldige postcode in, bijvoorbeeld 1012 AB.');
  const hn = String(houseNumberIn).trim();
  if (!/^\d{1,5}$/.test(hn)) throw badRequest('Vul een geldig huisnummer in.');
  const addition = additionIn.trim().toUpperCase().replace(/^[-\s]+/, '');
  let docs: any[];
  try {
    docs = await pdok(`free?q=*:*&fq=type:adres&fq=postcode:${postcode}&fq=huisnummer:${hn}&rows=50&fl=straatnaam,huisnummer,huisletter,huisnummertoevoeging,postcode,woonplaatsnaam,centroide_ll`);
  } catch {
    throw new GeocoderUnavailable('Adrescontrole is tijdelijk niet beschikbaar.');
  }
  if (!docs.length) return null;
  const add = (d: any) => `${d.huisletter ?? ''}${d.huisnummertoevoeging ?? ''}`.toUpperCase();
  const match = docs.find((d) => add(d) === addition) ?? (addition ? null : docs[0]);
  if (!match) return null;
  const pt = parsePoint(match.centroide_ll);
  if (!pt) return null;
  return { postcode, houseNumber: hn, addition: add(match) || addition, street: match.straatnaam, city: match.woonplaatsnaam, ...pt };
}

export async function lookupPostcode(postcodeIn: string) {
  const postcode = normalizePostcode(postcodeIn);
  if (!postcode) throw badRequest('Vul een geldige postcode in, bijvoorbeeld 1012 AB.');
  let docs: any[];
  try {
    docs = await pdok(`free?q=postcode:${postcode}&fq=type:postcode&rows=1&fl=postcode,woonplaatsnaam,centroide_ll`);
  } catch {
    throw new GeocoderUnavailable('Adrescontrole is tijdelijk niet beschikbaar.');
  }
  const d = docs[0];
  const pt = parsePoint(d?.centroide_ll);
  if (!d || !pt) return null;
  return { postcode, city: d.woonplaatsnaam as string, ...pt };
}

export async function reverseGeocode(lat: number, lng: number) {
  if (!(lat > 50.5 && lat < 53.8 && lng > 3.2 && lng < 7.3)) throw badRequest('Je locatie ligt buiten Nederland.');
  let docs: any[];
  try {
    docs = await pdok(`reverse?lat=${lat.toFixed(6)}&lon=${lng.toFixed(6)}&type=adres&rows=1&fl=postcode,huisnummer,huisletter,huisnummertoevoeging,straatnaam,woonplaatsnaam,centroide_ll`);
  } catch {
    throw new GeocoderUnavailable('Locatiebepaling is tijdelijk niet beschikbaar.');
  }
  const d = docs[0];
  if (!d) return null;
  return {
    postcode: d.postcode as string, houseNumber: String(d.huisnummer), addition: `${d.huisletter ?? ''}${d.huisnummertoevoeging ?? ''}`,
    street: d.straatnaam as string, city: d.woonplaatsnaam as string, lat, lng,
  };
}

export interface Zone { id: string; name: string; max_distance_m: number; fee_cents: number; min_order_cents: number; eta_minutes: number }

export interface Coverage {
  deliverable: boolean; reason?: 'outside_radius' | 'postcode_excluded' | 'no_zones';
  distanceM: number; zone: Zone | null; message: string;
}

/** Decides whether a coordinate (+postcode) is inside the delivery area. */
export async function coverageFor(point: { lat: number; lng: number }, postcode: string, db: Db = pool): Promise<Coverage> {
  const s = await getSettings(db);
  const zones = await q<Zone>('SELECT id, name, max_distance_m, fee_cents, min_order_cents, eta_minutes FROM public.delivery_zones WHERE active ORDER BY max_distance_m', [], db);
  const distanceM = haversineM({ lat: s.delivery.originLat, lng: s.delivery.originLng }, point);
  const rule = (await q<{ rule: string }>('SELECT rule FROM public.postcode_rules WHERE pc4 = $1', [postcode.slice(0, 4)], db))[0]?.rule;
  if (!zones.length) return { deliverable: false, reason: 'no_zones', distanceM, zone: null, message: s.delivery.outOfAreaMessage };
  if (rule === 'deny') return { deliverable: false, reason: 'postcode_excluded', distanceM, zone: null, message: s.delivery.outOfAreaMessage };
  let zone = zones.find((z) => distanceM <= z.max_distance_m) ?? null;
  if (!zone && rule === 'allow') zone = zones[zones.length - 1]!;
  if (!zone) return { deliverable: false, reason: 'outside_radius', distanceM, zone: null, message: s.delivery.outOfAreaMessage };
  return { deliverable: true, distanceM, zone, message: `Goed nieuws! We bezorgen bij jou in ±${zone.eta_minutes} minuten.` };
}
