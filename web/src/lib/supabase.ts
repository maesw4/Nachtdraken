// Browser Supabase client. Only PUBLIC values are used here (project URL + publishable/anon key); they are safe to
// ship to browsers because every table is protected by Row Level Security and all writes go through Edge Functions.
// Never put the service-role/secret key, Mollie or Resend keys in VITE_ variables.
import { createClient } from '@supabase/supabase-js';

const url = (import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/$/, '');
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '';

export const supabaseConfigured = Boolean(url && key);
if (!supabaseConfigured) console.error('Nachtdraken: VITE_SUPABASE_URL en VITE_SUPABASE_PUBLISHABLE_KEY ontbreken (zie .env.example).');

export const SUPABASE_URL = url || 'http://localhost:54321';
export const SUPABASE_KEY = key || 'ontbreekt';

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'nd_auth' },
});
