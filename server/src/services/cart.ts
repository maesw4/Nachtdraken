import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { one, q, tx } from '../db.js';
import { env } from '../env.js';
import { CART_COOKIE, type Env } from '../lib/http.js';
import { newToken, sha256 } from '../lib/security.js';

export interface CartRow { id: string; customer_id: string | null; email: string | null; discount_code: string | null; reward_id: string | null }

/** Ensure a logged-in user has a CRM customer record (staff accounts may also shop). */
export async function ensureCustomerForUser(user: { id: string; email: string; name: string; email_verified_at: string | null }) {
  const existing = await one<{ id: string }>(`SELECT id FROM customers WHERE user_id = $1`, [user.id]);
  if (existing) return existing.id;
  const row = await one<{ id: string }>(
    `INSERT INTO customers (user_id, email, name, is_guest, email_verified) VALUES ($1,$2,$3,false,$4) RETURNING id`,
    [user.id, user.email, user.name, !!user.email_verified_at]);
  return row!.id;
}

export async function getCart(c: Context<Env>, create: boolean): Promise<CartRow | null> {
  const user = c.get('user');
  const token = getCookie(c, CART_COOKIE);
  let cart: CartRow | undefined;
  if (token) cart = await one<CartRow>(`SELECT id, customer_id, email, discount_code, reward_id FROM carts WHERE token_hash = $1 AND converted_order_id IS NULL`, [sha256(token)]);
  if (user) {
    const customerId = await ensureCustomerForUser(user);
    const own = await one<CartRow>(`SELECT id, customer_id, email, discount_code, reward_id FROM carts WHERE customer_id = $1 AND converted_order_id IS NULL ORDER BY updated_at DESC LIMIT 1`, [customerId]);
    if (cart && own && cart.id !== own.id && cart.customer_id == null) {
      // Merge anonymous cart into the account cart after login.
      await tx(async (db) => {
        await db.query(`INSERT INTO cart_items (cart_id, product_id, qty) SELECT $1, product_id, qty FROM cart_items WHERE cart_id = $2
                        ON CONFLICT (cart_id, product_id) DO UPDATE SET qty = least(99, cart_items.qty + EXCLUDED.qty)`, [own.id, cart!.id]);
        await db.query(`DELETE FROM carts WHERE id = $1`, [cart!.id]);
      });
      cart = own;
      await rebindCookie(c, cart.id);
    } else if (cart && cart.customer_id == null) {
      await q(`UPDATE carts SET customer_id = $2, email = $3 WHERE id = $1`, [cart.id, customerId, user.email]);
      cart.customer_id = customerId;
    } else if (!cart || cart.customer_id !== customerId) {
      cart = own;
      if (cart) await rebindCookie(c, cart.id);
    }
    if (!cart && create) {
      const t = newToken();
      cart = await one<CartRow>(`INSERT INTO carts (token_hash, customer_id, email) VALUES ($1,$2,$3) RETURNING id, customer_id, email, discount_code, reward_id`, [sha256(t), customerId, user.email]);
      setCartCookie(c, t);
    }
    return cart ?? null;
  }
  if (!cart && create) {
    const t = newToken();
    cart = await one<CartRow>(`INSERT INTO carts (token_hash) VALUES ($1) RETURNING id, customer_id, email, discount_code, reward_id`, [sha256(t)]);
    setCartCookie(c, t);
  }
  return cart ?? null;
}

async function rebindCookie(c: Context, cartId: string) {
  const t = newToken();
  await q(`UPDATE carts SET token_hash = $2 WHERE id = $1`, [cartId, sha256(t)]);
  setCartCookie(c, t);
}
function setCartCookie(c: Context, token: string) {
  setCookie(c, CART_COOKIE, token, { httpOnly: true, secure: env.cookieSecure, sameSite: 'Lax', path: '/', maxAge: 60 * 86400 });
}

export async function cartItems(cartId: string) {
  return q<{ product_id: string; qty: number }>(`SELECT product_id, qty FROM cart_items WHERE cart_id = $1 ORDER BY added_at`, [cartId]);
}
