// Direct PostgreSQL access (SUPABASE_DB_URL) with real transactions. Functions connect as the database owner,
// so they bypass RLS: every function MUST authorise the caller itself (see http.ts: requireUser/requireStaff/requireAdmin).
import postgres from 'postgres';
import { env } from './env.ts';

const sql = postgres(env.dbUrl, {
  max: 4,
  prepare: false,            // compatible with Supabase's transaction pooler
  idle_timeout: 20,
  connect_timeout: 10,
  onnotice: () => {},
  types: {
    // bigint/numeric → number (amounts are cents, far below 2^53); date stays 'YYYY-MM-DD'
    int8: { to: 20, from: [20], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) },
    numeric: { to: 1700, from: [1700], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) },
    pgdate: { to: 1082, from: [1082], serialize: (x: unknown) => String(x), parse: (x: string) => x },
    // jsonb parameters may be passed as objects or as JSON.stringify(...) text
    json: { to: 114, from: [114, 3802], serialize: (x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x)), parse: (x: string) => JSON.parse(x) },
  } as any,
});

export interface Db {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number }>;
}

function wrap(s: any): Db {
  return {
    async query(text: string, params: unknown[] = []) {
      const r = await s.unsafe(text, params.map((p) => (p === undefined ? null : p)) as any[]);
      return { rows: Array.from(r) as any[], rowCount: r.count ?? r.length };
    },
  };
}

export const pool: Db = wrap(sql);

export async function q<T = any>(text: string, params: unknown[] = [], db: Db = pool): Promise<T[]> {
  return (await db.query(text, params)).rows as T[];
}
export async function one<T = any>(text: string, params: unknown[] = [], db: Db = pool): Promise<T | undefined> {
  return (await db.query(text, params)).rows[0] as T | undefined;
}
export async function tx<T>(fn: (c: Db) => Promise<T>): Promise<T> {
  return (await sql.begin((s: any) => fn(wrap(s)))) as T;
}
export const closeDb = () => sql.end({ timeout: 2 });
