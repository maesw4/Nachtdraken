// track — receives anonymous website analytics from the browser (only sent after the visitor accepted analytics).
//   POST /track   body (JSON, sent as text/plain so the browser can use keepalive without a CORS preflight):
//     { s: session uuid, v?: visitor uuid, d: 'mobile'|'tablet'|'desktop', l?: landing path, r?: referrer host,
//       e?: [{ t: type, id?: view uuid, p?: path, pid?: product uuid, q?: qty, list?: text }],
//       a?: { id: view uuid, sec: seconds }      active time since the last ping on that page view
//       end?: true }                             the visitor left (tab closed / hidden)
//
// Abuse protection: strict validation, no client-side 'purchase'/'order_completed' (those are written by the server from
// confirmed payments only), per-IP rate limit (the IP is hashed and only kept for a day in rate_limits), per-session
// caps on events and on active time (never more than the wall-clock time since the previous ping).
// Stored: random ids, page paths (no query strings), product ids, device type and referrer host. No IP, user agent,
// account, name, e-mail or address.
import { z } from 'zod';
import { one, tx } from '../_shared/db.ts';
import { badRequest } from '../_shared/errors.ts';
import { clientIp, createApp, rateLimit, serve } from '../_shared/http.ts';
import { sha256 } from '../_shared/security.ts';

const app = createApp('track');

const CLIENT_TYPES = ['page_view', 'product_view', 'product_click', 'add_to_cart', 'remove_from_cart', 'checkout_started'] as const;
const MAX_EVENTS_PER_SESSION = 1500;
const path = z.string().max(300).transform((p) => p.split(/[?#]/)[0]).refine((p) => p.startsWith('/'), 'path');
const schema = z.object({
  s: z.string().uuid(),
  v: z.string().uuid().optional(),
  d: z.enum(['mobile', 'tablet', 'desktop']).default('desktop'),
  l: path.optional(),
  r: z.string().max(200).regex(/^[a-z0-9.-]+$/i).optional(),
  e: z.array(z.object({
    t: z.enum(CLIENT_TYPES),
    id: z.string().uuid().optional(),
    p: path.optional(),
    pid: z.string().uuid().optional(),
    q: z.number().int().min(1).max(99).optional(),
    list: z.string().max(30).regex(/^[a-z0-9-]+$/).optional(),
  })).max(25).default([]),
  a: z.object({ id: z.string().uuid(), sec: z.number().int().min(1).max(120) }).optional(),
  end: z.boolean().optional(),
});

app.post('/', async (c) => {
  const raw = await c.req.text();
  if (raw.length > 12_000) throw badRequest('Te groot.');
  let json: unknown;
  try { json = JSON.parse(raw); } catch { throw badRequest('Ongeldige invoer.'); }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw badRequest('Ongeldige invoer.');
  const b = parsed.data;
  // Beheer pages are never analysed.
  b.e = b.e.filter((e) => !e.p?.startsWith('/beheer'));
  await rateLimit(`track:${(await sha256(clientIp(c))).slice(0, 24)}`, 240, 600);

  await tx(async (db) => {
    // Session: created on first contact, then reused. Locked so concurrent pings from two tabs add up correctly.
    let s = await one<any>(`select *, extract(epoch from now() - last_seen_at)::int as idle from analytics_sessions where id = $1 for update`, [b.s], db);
    if (!s) {
      const returning = b.v ? !!(await one(`select 1 from analytics_sessions where visitor_id = $1 limit 1`, [b.v], db)) : false;
      s = await one<any>(
        `insert into analytics_sessions (id, visitor_id, device, landing_path, referrer_host, is_returning)
         values ($1,$2,$3,$4,$5,$6) on conflict (id) do nothing returning *, 0 as idle`,
        [b.s, b.v ?? null, b.d, b.l ?? b.e.find((e) => e.p)?.p ?? '/', b.r ?? null, returning], db);
      if (!s) return; // lost a race with another tab: that request created it
    }
    if (s.event_count >= MAX_EVENTS_PER_SESSION) return;

    let added = 0, pageViews = 0;
    for (const e of b.e) {
      if (e.t === 'page_view' && !e.id) continue;
      if (e.t !== 'page_view' && e.t !== 'checkout_started' && !e.pid) continue;
      const r = await db.query(
        `insert into analytics_events (session_id, type, view_id, path, product_id, qty, list)
         select $1, $2, $3, $4, $5, $6, $7
          where $5::uuid is null or exists (select 1 from products where id = $5)
         on conflict (view_id) do nothing`,
        [b.s, e.t, e.t === 'page_view' ? e.id : null, e.p ?? null, e.pid ?? null,
         e.t === 'add_to_cart' || e.t === 'remove_from_cart' ? (e.q ?? 1) : null, e.list ?? null]);
      added += r.rowCount ?? 0;
      if (e.t === 'page_view') pageViews += r.rowCount ?? 0;
    }

    // Active time: never more than the time that really passed since the previous ping (+ a little slack).
    let sec = 0;
    if (b.a) {
      sec = Math.max(0, Math.min(b.a.sec, s.idle + 5));
      if (sec > 0) await db.query(`update analytics_events set active_seconds = active_seconds + $3 where view_id = $1 and session_id = $2`, [b.a.id, b.s, sec]);
    }
    await db.query(
      `update analytics_sessions set last_seen_at = now(), active_seconds = active_seconds + $2, page_views = page_views + $3,
              event_count = event_count + $4, ended_at = case when $5 then now() else null end where id = $1`,
      [b.s, sec, pageViews, added, !!b.end]);
  });
  return c.body(null, 204);
});

export default serve(app);
