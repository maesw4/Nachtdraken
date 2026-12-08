// Server-side carts. The browser keeps only a random cart token (x-cart-token header); the database stores its
// SHA-256 hash and the cart contents. Signed-in customers get their account cart; an anonymous cart is merged into
// it after login. Prices are never stored in the cart — they are recalculated from the database every time.
import type { Context } from 'hono';
import { one, pool, q, tx } from './db.ts';
import { ensureCustomerForUser } from './crm.ts';
import type { Env } from './http.ts';
import { newToken, sha256 } from './security.ts';

export interface CartRow { id: string; customer_id: string | null; email: string | null; discount_code: string | null; redemption_id: string | null }

const COLS = 'id, customer_id, email, discount_code, redemption_id';

function setToken(c: Context<Env>, token: string) {
  (c as any).set('cartToken', token);
  c.header('x-cart-token', token);
}
/** Token to return to the browser (only set when a new token was issued). */
export const issuedToken = (c: Context<Env>): string | undefined => (c as any).get('cartToken');

async function rebind(c: Context<Env>, cartId: string) {
  const t = newToken();
  await q(`update shopping_carts set token_hash = $2 where id = $1`, [cartId, await sha256(t)]);
  setToken(c, t);
}

export async function getCart(c: Context<Env>, create: boolean): Promise<CartRow | null> {
  const user = c.get('user');
  const token = (c.req.header('x-cart-token') ?? '').trim();
  let cart: CartRow | undefined;
  if (token && token.length >= 20 && token.length <= 100) {
    cart = await one<CartRow>(`select ${COLS} from shopping_carts where token_hash = $1 and converted_order_id is null`, [await sha256(token)]);
  }
  if (user) {
    const customerId = await ensureCustomerForUser(user);
    const own = await one<CartRow>(`select ${COLS} from shopping_carts where customer_id = $1 and converted_order_id is null order by updated_at desc limit 1`, [customerId]);
    if (cart && own && cart.id !== own.id && cart.customer_id == null) {
      // Merge the anonymous cart into the account cart after login.
      const anon = cart;
      await tx(async (db) => {
        await db.query(`insert into cart_items (cart_id, product_id, qty) select $1, product_id, qty from cart_items where cart_id = $2
                        on conflict (cart_id, product_id) do update set qty = least(99, cart_items.qty + excluded.qty)`, [own.id, anon.id]);
        await db.query(`delete from shopping_carts where id = $1`, [anon.id]);
      });
      cart = own;
      await rebind(c, cart.id);
    } else if (cart && cart.customer_id == null) {
      await q(`update shopping_carts set customer_id = $2, email = $3 where id = $1`, [cart.id, customerId, user.email]);
      cart.customer_id = customerId;
    } else if (!cart || cart.customer_id !== customerId) {
      cart = own;
      if (cart) await rebind(c, cart.id);
    }
    if (!cart && create) {
      const t = newToken();
      cart = await one<CartRow>(`insert into shopping_carts (token_hash, customer_id, email) values ($1,$2,$3) returning ${COLS}`, [await sha256(t), customerId, user.email]);
      setToken(c, t);
    }
    return cart ?? null;
  }
  // A visitor may not use a cart that belongs to an account (e.g. after logging out on a shared device).
  if (cart?.customer_id) {
    const owned = await one(`select 1 from customers where id = $1 and user_id is not null`, [cart.customer_id]);
    if (owned) cart = undefined;
  }
  if (!cart && create) {
    const t = newToken();
    cart = await one<CartRow>(`insert into shopping_carts (token_hash) values ($1) returning ${COLS}`, [await sha256(t)]);
    setToken(c, t);
  }
  return cart ?? null;
}

export async function cartItems(cartId: string, db = pool) {
  return q<{ product_id: string; qty: number }>(`select product_id, qty from cart_items where cart_id = $1 order by added_at`, [cartId], db);
}
