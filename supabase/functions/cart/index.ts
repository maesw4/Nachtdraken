// cart — the shopping cart (server-side). Browser sends x-cart-token (and the Supabase session when signed in).
//   GET    /cart                  → cart with server-calculated totals
//   POST   /cart/items            { productId, qty, mode: 'set'|'add' }
//   DELETE /cart                  → empty the cart
//   PUT    /cart/code             { code | null }       discount code
//   PUT    /cart/reward           { rewardId | null }   redeem points for a voucher / return an unused voucher's points
//   POST   /cart/preview          { postcode, houseNumber, addition }  totals for a delivery address (checkout)
import { z } from 'zod';
import { one, q, tx } from '../_shared/db.ts';
import { badRequest, conflict, HttpError, notFound } from '../_shared/errors.ts';
import { body, clientIp, createApp, rateLimit, serve, zUuid, type Env } from '../_shared/http.ts';
import { cartItems, getCart, issuedToken } from '../_shared/cart.ts';
import { coverageFor, GeocoderUnavailable, lookupAddress } from '../_shared/delivery.ts';
import { priceCart } from '../_shared/pricing.ts';
import { getSettings } from '../_shared/settings.ts';
import { cancelRedemption, redeemReward } from '../_shared/loyalty.ts';
import { ensureCustomerForUser } from '../_shared/crm.ts';
import type { Context } from 'hono';

const app = createApp('cart');

async function cartResponse(c: Context<Env>, extra: { zone?: any } = {}) {
  const cart = await getCart(c, false);
  const token = issuedToken(c);
  if (!cart) return { items: [], totals: await priceCart({ items: [] }), code: null, rewardId: null, cartToken: token ?? null };
  const items = await cartItems(cart.id);
  const user = c.get('user');
  const totals = await priceCart({
    items: items.map((i) => ({ productId: i.product_id, qty: i.qty })), customerId: cart.customer_id, email: cart.email,
    registeredCustomerId: user ? cart.customer_id : null, code: cart.discount_code, redemptionId: cart.redemption_id, zone: extra.zone ?? null,
  });
  return { totals, code: cart.discount_code, rewardId: totals.reward?.id ?? null, cartToken: token ?? null };
}

app.get('/', async (c) => c.json(await cartResponse(c)));

app.post('/items', async (c) => {
  await rateLimit(`cart:${clientIp(c)}`, 240, 300);
  const b = await body(c, z.object({ productId: zUuid, qty: z.number().int().min(0).max(99), mode: z.enum(['set', 'add']).default('set') }));
  const cart = (await getCart(c, true))!;
  const p = await one<any>(`select p.id, p.stock, p.available, p.deleted_at, p.age_restricted, c.restriction, c.active as cat_active
                              from products p left join product_categories c on c.id = p.category_id where p.id = $1`, [b.productId]);
  if (!p || p.deleted_at) throw notFound('Dit product bestaat niet (meer).');
  const current = (await one<{ qty: number }>(`select qty from cart_items where cart_id = $1 and product_id = $2`, [cart.id, b.productId]))?.qty ?? 0;
  let qty = b.mode === 'add' ? current + b.qty : b.qty;
  if (qty > 0) {
    const s = await getSettings();
    if (!p.available || p.restriction === 'tobacco' || p.cat_active === false) throw conflict('Dit product is momenteel niet beschikbaar.');
    if (p.age_restricted && !s.legal.alcoholSalesEnabled) throw conflict('Dit product is (nog) niet online te bestellen.');
    if (p.stock != null && qty > p.stock) {
      if (p.stock <= 0) throw conflict('Dit product is uitverkocht.');
      qty = p.stock;
    }
    qty = Math.min(qty, 99);
    await q(`insert into cart_items (cart_id, product_id, qty) values ($1,$2,$3) on conflict (cart_id, product_id) do update set qty = excluded.qty`, [cart.id, b.productId, qty]);
  } else {
    await q(`delete from cart_items where cart_id = $1 and product_id = $2`, [cart.id, b.productId]);
  }
  await q(`update shopping_carts set updated_at = now(), abandoned_email_at = null where id = $1`, [cart.id]);
  return c.json(await cartResponse(c));
});

app.delete('/', async (c) => {
  const cart = await getCart(c, false);
  if (cart) {
    await q(`delete from cart_items where cart_id = $1`, [cart.id]);
    await q(`update shopping_carts set discount_code = null, updated_at = now() where id = $1`, [cart.id]);
  }
  return c.json(await cartResponse(c));
});

app.put('/code', async (c) => {
  const b = await body(c, z.object({ code: z.string().trim().max(40).nullable() }));
  const cart = (await getCart(c, true))!;
  if (b.code) {
    await rateLimit(`code:${clientIp(c)}`, 20, 600);
    const exists = await one(`select 1 from discount_codes where upper(code) = upper($1)`, [b.code]);
    if (!exists) throw badRequest('Deze kortingscode bestaat niet of is niet meer geldig.');
  }
  await q(`update shopping_carts set discount_code = $2, updated_at = now() where id = $1`, [cart.id, b.code ? b.code.toUpperCase() : null]);
  const res = await cartResponse(c);
  if (b.code && res.totals.codeError) {
    await q(`update shopping_carts set discount_code = null where id = $1`, [cart.id]);
    throw badRequest(res.totals.codeError);
  }
  return c.json(res);
});

// Choosing a reward redeems the points right away (a personal voucher); removing it returns the points.
app.put('/reward', async (c) => {
  const b = await body(c, z.object({ rewardId: zUuid.nullable() }));
  const user = c.get('user');
  if (b.rewardId && !user) throw badRequest('Log in om je spaarpunten te gebruiken.');
  const cart = (await getCart(c, true))!;
  const s = await getSettings();
  if (user) {
    const customerId = await ensureCustomerForUser(user);
    await tx(async (db) => {
      const cur = cart.redemption_id ? await one<any>(`select * from loyalty_redemptions where id = $1 for update`, [cart.redemption_id], db) : null;
      if (cur && cur.status === 'active' && cur.reward_id === b.rewardId) return;      // unchanged
      if (cur && cur.status === 'active') await cancelRedemption(db, customerId, cur.id, 'Beloning uit mandje gehaald: punten terug');
      await db.query(`update shopping_carts set redemption_id = null where id = $1`, [cart.id]);
      if (b.rewardId) {
        // A voucher redeemed earlier (e.g. in another cart) is reused when it is for the same reward.
        const open = await one<any>(`select * from loyalty_redemptions where customer_id = $1 and status = 'active' for update`, [customerId], db);
        let red = open && open.reward_id === b.rewardId ? open : null;
        if (open && !red) await cancelRedemption(db, customerId, open.id, 'Andere beloning gekozen: punten terug');
        if (!red) red = await redeemReward(db, customerId, b.rewardId, s.loyalty.enabled);
        await db.query(`update shopping_carts set redemption_id = $2, updated_at = now() where id = $1`, [cart.id, red.id]);
      }
    });
  }
  const res = await cartResponse(c);
  if (b.rewardId && res.totals.rewardError) throw badRequest(res.totals.rewardError);
  return c.json(res);
});

app.post('/preview', async (c) => {
  await rateLimit(`preview:${clientIp(c)}`, 60, 300);
  const b = await body(c, z.object({ postcode: z.string().max(10), houseNumber: z.string().max(10), addition: z.string().max(10).default('') }));
  let address, coverage = null;
  try {
    address = await lookupAddress(b.postcode, b.houseNumber, b.addition);
  } catch (e) {
    if (e instanceof GeocoderUnavailable) throw new HttpError(503, e.message, 'geocoder');
    throw e;
  }
  if (address) coverage = await coverageFor(address, address.postcode);
  const res = await cartResponse(c, { zone: coverage?.deliverable ? coverage.zone : null });
  return c.json({ ...res, address, coverage });
});

export default serve(app);
