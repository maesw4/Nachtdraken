// Web Crypto helpers (available in Supabase Edge Functions / Deno and Node ≥ 20).
export function newToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Constant-time string comparison (secrets, tokens). */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/**
 * Verifies a Standard Webhooks / Svix signature (used by both the Supabase Send Email Hook and Resend webhooks).
 * signed content = "<id>.<timestamp>.<raw body>", HMAC-SHA256 with the base64 secret after "whsec_";
 * the signature header holds one or more space-separated "v1,<base64>" values. Old timestamps are refused (replays).
 */
export async function verifyWebhookSignature(secret: string, id: string, timestamp: string, signatureHeader: string, rawBody: string, toleranceSec = 300): Promise<boolean> {
  if (!secret || !id || !timestamp || !signatureHeader) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > toleranceSec) return false;
  const b64 = secret.replace(/^v1,/, '').replace(/^whsec_/, '');
  let keyBytes: Uint8Array<ArrayBuffer>;
  try { keyBytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)); } catch { return false; }
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${rawBody}`)));
  let expected = '';
  for (const x of mac) expected += String.fromCharCode(x);
  expected = btoa(expected);
  return signatureHeader.split(' ').some((part) => {
    const [version, sig] = part.split(',');
    return version === 'v1' && !!sig && safeEqual(sig, expected);
  });
}
