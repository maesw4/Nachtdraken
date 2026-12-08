// redeem-loyalty-points — exchange points for a personal, single-use voucher (signed-in customers only).
//   POST /redeem-loyalty-points          { rewardId }       deduct points → voucher (status active)
//   POST /redeem-loyalty-points/cancel   { redemptionId }   unused voucher → points back
// The balance check, the deduction and the voucher are one database transaction with the loyalty account row locked,
// so a customer can never redeem more than their balance, also not with two requests at the same time.
// The checkout uses an open voucher automatically (cart → PUT /cart/reward does the same in one step).
import { z } from 'zod';
import { tx } from '../_shared/db.ts';
import { body, createApp, rateLimit, requireUser, serve, zUuid } from '../_shared/http.ts';
import { ensureCustomerForUser } from '../_shared/crm.ts';
import { balanceOf, cancelRedemption, redeemReward } from '../_shared/loyalty.ts';
import { getSettings } from '../_shared/settings.ts';

const app = createApp('redeem-loyalty-points');

app.post('/', async (c) => {
  const user = requireUser(c);
  await rateLimit(`redeem:${user.id}`, 20, 600);
  const b = await body(c, z.object({ rewardId: zUuid }));
  const customerId = await ensureCustomerForUser(user);
  const s = await getSettings();
  const out = await tx(async (db) => {
    const red = await redeemReward(db, customerId, b.rewardId, s.loyalty.enabled);
    return { redemption: { id: red.id, rewardName: red.reward_name, points: red.points, discountCents: red.discount_cents, status: red.status }, balance: await balanceOf(db, customerId) };
  });
  return c.json(out, 201);
});

app.post('/cancel', async (c) => {
  const user = requireUser(c);
  const b = await body(c, z.object({ redemptionId: zUuid }));
  const customerId = await ensureCustomerForUser(user);
  const balance = await tx(async (db) => {
    await cancelRedemption(db, customerId, b.redemptionId);
    return balanceOf(db, customerId);
  });
  return c.json({ ok: true, balance });
});

export default serve(app);
