// calculate-loyalty-points — loyalty points maths, always on the server.
//   POST /calculate-loyalty-points/preview  { items: [{ productId, qty }] }   points a basket would earn (public)
//   POST /calculate-loyalty-points/award    { order }                         staff: credit an order's points now
// Points are normally credited automatically when the payment is confirmed (setting loyalty.awardOn = 'paid') or when
// the order is delivered ('delivered'). /award is the manual fallback; it is idempotent (key earn:<orderId>), so
// points can never be credited twice for one order, and it refuses unpaid or cancelled orders.
import { z } from 'zod';
import { one, tx } from '../_shared/db.ts';
import { conflict } from '../_shared/errors.ts';
import { audit, body, clientIp, createApp, rateLimit, requireStaff, serve, zUuid } from '../_shared/http.ts';
import { priceCart } from '../_shared/pricing.ts';
import { awardOrderPoints } from '../_shared/loyalty.ts';
import { orderIdFrom } from '../_shared/ids.ts';

const app = createApp('calculate-loyalty-points');

app.post('/preview', async (c) => {
  await rateLimit(`points-preview:${clientIp(c)}`, 120, 300);
  const b = await body(c, z.object({ items: z.array(z.object({ productId: zUuid, qty: z.number().int().min(1).max(99) })).max(100) }));
  const t = await priceCart({ items: b.items });
  return c.json({ points: t.pointsToEarn, lines: t.lines.map((l) => ({ productId: l.productId, qty: l.qty, pointsEach: l.pointsEach, points: l.pointsEach * l.qty })) });
});

app.post('/award', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ order: z.string().min(4).max(40) }));
  const id = await orderIdFrom(b.order);
  const o = (await one<any>(`select status, payment_status, points_awarded_at from orders where id = $1`, [id]))!;
  if (o.status === 'cancelled' || !['paid', 'partially_refunded'].includes(o.payment_status)) throw conflict('Punten worden alleen toegekend voor betaalde bestellingen.');
  const awarded = await tx((db) => awardOrderPoints(db, id, u.id));
  if (awarded > 0) await audit(u.id, 'points.award', 'order', id, { points: awarded });
  return c.json({ awarded, alreadyAwarded: awarded === 0 && !!o.points_awarded_at });
});

export default serve(app);
