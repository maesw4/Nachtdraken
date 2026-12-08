// Resolve an order reference (uuid or order number) to its id.
import { one } from './db.ts';
import { notFound } from './errors.ts';

export async function orderIdFrom(ref: string): Promise<string> {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
  if (!isUuid && !/^[A-Za-z0-9-]{4,30}$/.test(ref)) throw notFound('Bestelling niet gevonden.');
  const o = await one<{ id: string }>(isUuid ? `select id from orders where id = $1::uuid` : `select id from orders where number = upper($1)`, [ref]);
  if (!o) throw notFound('Bestelling niet gevonden.');
  return o.id;
}
