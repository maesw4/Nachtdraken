// create-order — checkout. Validates the cart and address, recalculates every price from the database inside a
// transaction (browser prices are never trusted), reserves stock / code / loyalty voucher, creates the order and
// order lines, then starts the payment and returns the provider's checkout URL.
//   GET  /create-order/availability   → { provider, opening } (is online payment available, is the shop open)
//   POST /create-order                 checkout form; headers: x-cart-token, x-idempotency-key (one per attempt)
import { z } from 'zod';
import { badRequest } from '../_shared/errors.ts';
import { body, clientIp, createApp, rateLimit, serve, zDate, zEmail, zPhone } from '../_shared/http.ts';
import { normalizePostcode } from '../_shared/format.ts';
import { getCart } from '../_shared/cart.ts';
import { createOrder } from '../_shared/orders.ts';
import { activeProvider } from '../_shared/payments.ts';
import { getSettings, openingState } from '../_shared/settings.ts';

const app = createApp('create-order');

app.get('/availability', async (c) => {
  const s = await getSettings();
  return c.json({ provider: activeProvider(), opening: openingState(s), methods: ['ideal', 'creditcard', 'applepay', 'bancontact'] });
});

const checkoutSchema = z.object({
  name: z.string().trim().min(2, 'Vul je naam in.').max(120),
  email: zEmail,
  phone: zPhone,
  postcode: z.string().refine((v) => !!normalizePostcode(v), 'Vul een geldige postcode in, bijvoorbeeld 1012 AB.'),
  houseNumber: z.string().trim().regex(/^\d{1,5}$/, 'Vul een geldig huisnummer in.'),
  addition: z.string().trim().max(10).default(''),
  instructions: z.string().trim().max(500).default(''),
  paymentMethod: z.enum(['ideal', 'creditcard', 'applepay', 'bancontact']),
  birthDate: zDate.nullable().default(null),
  marketingOptIn: z.boolean().default(false),
  saveAddress: z.boolean().default(false),
  acceptTerms: z.boolean(),
});

app.post('/', async (c) => {
  await rateLimit(`checkout:${clientIp(c)}`, 15, 600);
  const b = await body(c, checkoutSchema);
  const key = (c.req.header('x-idempotency-key') ?? '').trim();
  if (key && !/^[A-Za-z0-9_-]{16,80}$/.test(key)) throw badRequest('Ongeldig verzoek.');
  const user = c.get('user');
  const cart = await getCart(c, false);
  if (!cart) throw badRequest('Je winkelmandje is leeg.');
  // Anonymous analytics session (sent only when the visitor accepted analytics). Used for the order funnel; cleared
  // from the order as soon as the payment outcome is known.
  const sess = (c.req.header('x-nd-session') ?? '').trim().toLowerCase();
  const res = await createOrder({
    cartId: cart.id, user, ...b, code: cart.discount_code, redemptionId: user ? cart.redemption_id : null, idempotencyKey: key || null,
    analyticsSession: /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(sess) ? sess : null,
  });
  return c.json(res);
});

export default serve(app);
