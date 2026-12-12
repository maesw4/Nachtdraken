// Website analytics, privacy-first. NOTHING is measured until the visitor chooses "Accepteren" in the cookie banner;
// "Alleen noodzakelijk" (or no choice yet) means no analytics requests, no ids in localStorage, no Vercel Analytics.
//
// What is sent (to our own Supabase `track` function): a random session id, a random visitor id (to estimate unique and
// returning visitors), device type (from the screen width), page paths without query strings, product ids, cart changes,
// checkout start, the referrer's host name and the time the page was actively used. Never names, e-mail addresses,
// account ids, addresses or search terms. Purchases are recorded by the server from confirmed payments only.
//
// Active time: counted in 5-second ticks only while the tab is visible AND focused AND the visitor interacted in the last
// 60 seconds (mouse, keyboard, scroll, touch). Sent every 15 s and when the visitor switches tab / leaves. A session ends
// after 30 minutes without activity; coming back within 30 minutes continues the same session (also across tabs).
import { SUPABASE_URL, supabaseConfigured } from './supabase';

const CONSENT_KEY = 'nd_consent';
const SESSION_KEY = 'nd_as';
const VISITOR_KEY = 'nd_vid';
const SESSION_TIMEOUT_MS = 30 * 60_000;
const IDLE_MS = 60_000;
const TICK_MS = 5_000;
const FLUSH_MS = 15_000;

export type Consent = { analytics: boolean; at: string; v: 1 };

// ───────── Consent ─────────
export function getConsent(): Consent | null {
  try { const c = JSON.parse(localStorage.getItem(CONSENT_KEY) ?? 'null'); return c && c.v === 1 ? c : null; } catch { return null; }
}
export function setConsent(analytics: boolean) {
  try {
    localStorage.setItem(CONSENT_KEY, JSON.stringify({ analytics, at: new Date().toISOString(), v: 1 } satisfies Consent));
    if (!analytics) { localStorage.removeItem(SESSION_KEY); localStorage.removeItem(VISITOR_KEY); }
  } catch { /* private mode */ }
  window.dispatchEvent(new Event('nd-consent'));
  if (analytics) start(); else stop();
}
export const analyticsAllowed = () => getConsent()?.analytics === true && supabaseConfigured;

// ───────── Session ─────────
const uuid = () => crypto.randomUUID();
function readSession(): { id: string; last: number; new?: boolean } | null {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null'); } catch { return null; }
}
/** The current session, renewed after 30 minutes without activity. */
function session(touch = true) {
  let s = readSession();
  const now = Date.now();
  let fresh = false;
  if (!s || now - s.last > SESSION_TIMEOUT_MS) { s = { id: uuid(), last: now }; fresh = true; }
  if (touch) s.last = now;
  try { localStorage.setItem(SESSION_KEY, JSON.stringify({ id: s.id, last: s.last })); } catch { /* ignore */ }
  return { id: s.id, fresh };
}
function visitor() {
  try {
    let v = localStorage.getItem(VISITOR_KEY);
    if (!v) { v = uuid(); localStorage.setItem(VISITOR_KEY, v); }
    return v;
  } catch { return undefined; }
}
/** For create-order: lets the server count the completed order in the funnel (only with consent). */
export function analyticsSessionId(): string | null {
  if (!analyticsAllowed()) return null;
  const s = readSession();
  return s && Date.now() - s.last <= SESSION_TIMEOUT_MS ? s.id : null;
}

const device = () => (window.innerWidth < 640 ? 'mobile' : window.innerWidth < 1024 ? 'tablet' : 'desktop');
function referrerHost() {
  try {
    if (!document.referrer) return undefined;
    const h = new URL(document.referrer).hostname;
    return h && h !== location.hostname ? h : undefined;
  } catch { return undefined; }
}

// ───────── Queue + transport ─────────
type Ev = { t: string; id?: string; p?: string; pid?: string; q?: number; list?: string };
let queue: Ev[] = [];
let currentView: { id: string; path: string } | null = null;
let activeSec = 0;
let lastInteraction = Date.now();
let timers: number[] = [];
let started = false;
let landing: string | undefined;
let sessionIdSent: string | null = null;

function send(end = false) {
  if (!analyticsAllowed()) { queue = []; activeSec = 0; return; }
  if (!queue.length && activeSec < 1 && !end) return;
  const s = session(!end);
  const isNewToServer = sessionIdSent !== s.id;
  const body: Record<string, unknown> = { s: s.id, v: visitor(), d: device() };
  if (isNewToServer) { body.l = landing ?? location.pathname; const r = referrerHost(); if (r) body.r = r; }
  if (queue.length) body.e = queue.splice(0, 25);
  if (activeSec >= 1 && currentView) { body.a = { id: currentView.id, sec: Math.min(120, Math.round(activeSec)) }; activeSec = 0; }
  if (end) body.end = true;
  sessionIdSent = s.id;
  // text/plain = a "simple" request: no CORS preflight, and keepalive lets it finish while the page unloads.
  fetch(`${SUPABASE_URL}/functions/v1/track`, { method: 'POST', body: JSON.stringify(body), keepalive: true, headers: { 'content-type': 'text/plain' } })
    .catch(() => { /* analytics must never disturb the shop */ });
  if (queue.length) send(end);
}

function push(e: Ev) {
  if (!analyticsAllowed()) return;
  queue.push(e);
  if (queue.length >= 10) send();
}

// ───────── Public API ─────────
export const track = {
  /** New page (route change). Finishes the active time of the previous page first. */
  page(path: string) {
    if (!analyticsAllowed() || path.startsWith('/beheer')) { currentView = null; return; }
    if (currentView?.path === path) return;
    const prev = session(false);
    if (prev.fresh) { landing = path; sessionIdSent = null; }
    if (currentView && activeSec >= 1) send();
    currentView = { id: uuid(), path };
    activeSec = 0;
    lastInteraction = Date.now();
    push({ t: 'page_view', id: currentView.id, p: path });
    send(); // right away, so the server's clock for this page's active time starts now
  },
  productView: (productId: string) => push({ t: 'product_view', pid: productId, p: location.pathname }),
  productClick: (productId: string, list: string) => push({ t: 'product_click', pid: productId, p: location.pathname, list }),
  cart(productId: string, delta: number) {
    if (delta === 0) return;
    push({ t: delta > 0 ? 'add_to_cart' : 'remove_from_cart', pid: productId, q: Math.min(99, Math.abs(delta)), p: location.pathname });
  },
  checkoutStarted: () => push({ t: 'checkout_started', p: location.pathname }),
};

// ───────── Active-time measurement ─────────
const onInteract = () => { lastInteraction = Date.now(); };
const onHide = () => { if (document.visibilityState === 'hidden') send(true); };
const onPageHide = () => send(true);

function tick() {
  if (!currentView) return;
  const active = document.visibilityState === 'visible' && document.hasFocus() && Date.now() - lastInteraction < IDLE_MS;
  if (active) activeSec += TICK_MS / 1000;
}

export function start() {
  if (started || !analyticsAllowed()) return;
  started = true;
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart', 'wheel'] as const) window.addEventListener(ev, onInteract, { passive: true });
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', onPageHide);
  timers = [window.setInterval(tick, TICK_MS), window.setInterval(() => send(), FLUSH_MS)];
  track.page(location.pathname);
}

export function stop() {
  if (!started) return;
  started = false;
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart', 'wheel'] as const) window.removeEventListener(ev, onInteract);
  document.removeEventListener('visibilitychange', onHide);
  window.removeEventListener('pagehide', onPageHide);
  timers.forEach(clearInterval);
  timers = [];
  queue = []; currentView = null; activeSec = 0;
}
