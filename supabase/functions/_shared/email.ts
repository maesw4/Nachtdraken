// E-mail: editable templates → outbox (email_logs) → worker → Resend → delivery webhooks.
//
//   queueEmail        stores template + variables (one row per message, dedupe_key = "send this only once")
//   processEmailQueue renders and sends due messages; temporary errors are retried with back-off, permanent ones
//                     (invalid address, unverified domain, earlier hard bounce) are not
//   sendAuthEmail     used by the Supabase Send Email Hook: renders and sends right away (Auth waits for it); the
//                     one-time link is never stored readable, only a copy with the link removed
//   applyDeliveryEvent updates a message from a (verified) Resend webhook: delivered / bounced / complained / failed
//
// Without RESEND_API_KEY messages are rendered and stored with status 'logged' (visible in E-mailbeheer) and nothing
// leaves the server. GDPR: marketing templates are only sent to customers with marketing consent; consent is checked
// when queueing AND again right before sending, and every marketing mail carries an unsubscribe link + header.
import { one, pool, q, type Db } from './db.ts';
import { env, functionsUrl } from './env.ts';
import { escapeHtml, euro } from './format.ts';
import { getSettings } from './settings.ts';
import { SmtpError, smtpSend } from './smtp.ts';

export interface QueueOpts {
  templateKey: string; to: string; customerId?: string | null; orderId?: string | null;
  vars: Record<string, string | number>; rawVars?: Record<string, string>;
  dedupeKey?: string; sendAfter?: Date; force?: boolean; resentFrom?: string | null;
}

// Brand colours of the website (dark theme) — e-mail clients need them inline.
const C = { page: '#0B0B0C', card: '#161618', line: '#2A2A2E', panel: '#1F1F22', text: '#F2F0EC', muted: '#A9A6A0', accent: '#E43B24', accentText: '#FFFFFF' };
const FONT = `'Helvetica Neue',Helvetica,Arial,sans-serif`;

export const EMAIL_RE = /^[^\s@<>(),;:"\[\]]+@[^\s@<>(),;:"\[\]]+\.[a-z]{2,}$/i;
const MAX_ATTEMPTS = 6;

function fill(tpl: string, vars: Record<string, string | number>, raw: Record<string, string>, html: boolean) {
  return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => {
    if (k in raw) return html ? raw[k]! : (raw[`${k}__text`] ?? '');
    const v = vars[k];
    return v == null ? '' : html ? escapeHtml(String(v)) : String(v);
  });
}

const inline = (s: string) => s.replace(/\*\*(.+?)\*\*/g, `<strong style="color:${C.text}">$1</strong>`).replace(/\n/g, '<br>');

/** Body syntax: blank line = paragraph, # Kop, ## Tussenkop, **vet**, [[Knoptekst|https://link]] = knop, {{var}} = variabele.
 *  A paragraph that is empty after filling in the variables disappears (optional lines). */
export function renderBody(body: string, vars: Record<string, string | number>, raw: Record<string, string> = {}) {
  const blocks = fill(body, vars, raw, true).split(/\n{2,}/).filter((b) => b.trim());
  const html = blocks.map((block) => {
    const btn = /^\s*\[\[([^|\]]+)\|([^\]]+)\]\]\s*$/.exec(block);
    if (btn) {
      const href = btn[2]!.trim();
      const safe = /^(https?:\/\/|mailto:|#)/.test(href) ? href : '#';
      return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:26px 0"><tr><td bgcolor="${C.accent}" style="border-radius:999px">`
        + `<a href="${safe}" style="display:inline-block;padding:15px 28px;border-radius:999px;background:${C.accent};color:${C.accentText};font-family:${FONT};font-size:16px;font-weight:700;text-decoration:none">${btn[1]!.trim()}</a></td></tr></table>`;
    }
    const h1 = /^\s*#\s+(.+)$/s.exec(block);
    if (h1 && !h1[1]!.startsWith('#')) return `<h1 style="margin:0 0 18px;font-family:${FONT};font-size:28px;line-height:1.15;font-weight:800;color:${C.text};letter-spacing:-0.5px">${inline(h1[1]!.trim())}</h1>`;
    const h2 = /^\s*##\s+(.+)$/s.exec(block);
    if (h2) return `<h2 style="margin:26px 0 10px;font-family:${FONT};font-size:18px;font-weight:800;color:${C.text}">${inline(h2[1]!.trim())}</h2>`;
    if (/^\s*<(table|div)/.test(block)) return block;
    return `<p style="margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:1.6;color:${C.muted}">${inline(block)}</p>`;
  }).join('\n');
  const text = fill(body, vars, raw, false).split(/\n{2,}/).filter((b) => b.trim()).join('\n\n')
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$1: $2').replace(/\*\*/g, '').replace(/^#{1,2}\s+(.+)$/gm, (_, t) => t.toUpperCase());
  return { html, text };
}

export async function wrapLayout(inner: string, opts: { unsubscribeUrl?: string; preheader?: string } = {}) {
  const s = await getSettings();
  const addr = [s.store.street, `${s.store.postcode} ${s.store.city}`.trim()].filter(Boolean).join(', ');
  const small = `font-family:${FONT};font-size:12px;line-height:1.6;color:${C.muted}`;
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark"><title>${escapeHtml(opts.preheader ?? 'Nachtdraken')}</title>
<style>@media (max-width:600px){.nd-pad{padding:24px 20px!important}.nd-outer{padding:12px 8px!important}}</style></head>
<body style="margin:0;padding:0;background:${C.page}" bgcolor="${C.page}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(opts.preheader ?? '')}&#8199;&#65279;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${C.page}" style="background:${C.page}"><tr><td class="nd-outer" align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px">
<tr><td style="padding:6px 8px 22px"><a href="${env.siteUrl}" style="text-decoration:none"><img src="${env.siteUrl}/brand/nachtdraken-logo-email-on-dark.png" width="150" height="30" alt="NACHTDRAKEN" style="display:block;border:0;height:30px;width:150px;color:${C.text};font-family:${FONT};font-size:20px;font-weight:800"></a></td></tr>
<tr><td class="nd-pad" bgcolor="${C.card}" style="background:${C.card};border:1px solid ${C.line};border-radius:24px;padding:36px 34px">
<div style="height:4px;width:44px;background:${C.accent};border-radius:4px;margin:0 0 24px"></div>
${inner}
</td></tr>
<tr><td style="padding:22px 10px 0;${small}">
${escapeHtml(s.store.name)}${addr ? ` · ${escapeHtml(addr)}` : ''}${s.store.kvk ? ` · KvK ${escapeHtml(s.store.kvk)}` : ''}<br>
Vragen? Antwoord gewoon op deze e-mail${s.store.phone ? ` of bel ${escapeHtml(s.store.phone)}` : ''}.
${opts.unsubscribeUrl ? `<br><a href="${opts.unsubscribeUrl}" style="color:${C.muted}">Afmelden voor nieuws en aanbiedingen</a>` : ''}
</td></tr></table></td></tr></table></body></html>`;
}

/** Key/value block (order number, date, payment …). Returns html + a plain-text version (use as rawVars). */
export function infoTable(rows: [string, string][]) {
  const list = rows.filter(([, v]) => v);
  const html = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${C.panel}" style="background:${C.panel};border-radius:16px;margin:4px 0 22px">`
    + list.map(([k, v], i) => `<tr><td style="padding:${i ? 4 : 16}px 18px ${i === list.length - 1 ? 16 : 4}px;font-family:${FONT};font-size:14px;color:${C.muted};white-space:nowrap;vertical-align:top">${escapeHtml(k)}</td>`
      + `<td align="right" style="padding:${i ? 4 : 16}px 18px ${i === list.length - 1 ? 16 : 4}px;font-family:${FONT};font-size:14px;color:${C.text};font-weight:600">${escapeHtml(v)}</td></tr>`).join('')
    + `</table>`;
  const text = list.map(([k, v]) => `${k}: ${v}`).join('\n');
  return { html, text };
}

export function itemsTable(items: { name: string; qty: number; unit_price_cents: number; line_total_cents: number; unit_label?: string }[], totals: { label: string; cents: number; bold?: boolean }[]) {
  const money = (c: number) => (c < 0 ? '−' + euro(-c) : euro(c));
  const rows = items.map((i) => `<tr><td style="padding:12px 0;border-bottom:1px solid ${C.line};font-family:${FONT};font-size:15px;color:${C.text}">`
    + `<span style="display:inline-block;min-width:30px;color:${C.accent};font-weight:800">${i.qty}×</span>${escapeHtml(i.name)}`
    + `<div style="padding-left:30px;font-size:13px;color:${C.muted}">${i.unit_label ? `${escapeHtml(i.unit_label)} · ` : ''}${euro(i.unit_price_cents)} per stuk</div></td>`
    + `<td align="right" style="padding:12px 0;border-bottom:1px solid ${C.line};font-family:${FONT};font-size:15px;color:${C.text};white-space:nowrap;vertical-align:top">${euro(i.line_total_cents)}</td></tr>`).join('');
  const tot = totals.map((t) => `<tr><td style="padding:${t.bold ? '12px 0 0' : '5px 0'};font-family:${FONT};${t.bold ? `font-size:18px;font-weight:800;color:${C.text}` : `font-size:14px;color:${C.muted}`}">${escapeHtml(t.label)}</td>`
    + `<td align="right" style="padding:${t.bold ? '12px 0 0' : '5px 0'};font-family:${FONT};${t.bold ? `font-size:18px;font-weight:800;color:${C.text}` : `font-size:14px;color:${C.muted}`}">${money(t.cents)}</td></tr>`).join('');
  const html = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 24px">${rows}<tr><td colspan="2" style="height:10px"></td></tr>${tot}</table>`;
  const text = items.map((i) => `${i.qty}× ${i.name} (${euro(i.unit_price_cents)} p.st.)  ${euro(i.line_total_cents)}`).join('\n') + '\n'
    + totals.map((t) => `${t.label}: ${money(t.cents)}`).join('\n');
  return { html, text };
}

/** Queue an e-mail. Returns the stored status, or null when the template is disabled or the dedupe key exists. */
export async function queueEmail(o: QueueOpts, db: Db = pool): Promise<{ id: string; status: string } | null> {
  const t = await one<any>(`select key, enabled, is_marketing from email_templates where key = $1`, [o.templateKey], db);
  if (!t) throw new Error(`Unknown email template ${o.templateKey}`);
  if (!t.enabled && !o.force) return null;
  let status = 'queued', error: string | null = null;
  if (t.is_marketing) {
    const c = o.customerId ? await one<any>(`select marketing_consent from customers where id = $1`, [o.customerId], db) : null;
    if (!c?.marketing_consent) { status = 'skipped'; error = 'Geen toestemming voor marketingmail'; }
  }
  const row = await one<{ id: string; status: string }>(
    `insert into email_logs (template_key, to_email, customer_id, order_id, vars, raw_vars, status, dedupe_key, send_after, error, resent_from)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (dedupe_key) do nothing returning id, status`,
    [o.templateKey, o.to.trim().toLowerCase(), o.customerId ?? null, o.orderId ?? null, JSON.stringify(o.vars), JSON.stringify(o.rawVars ?? {}), status,
      o.dedupeKey ?? null, o.sendAfter ?? new Date(), error, o.resentFrom ?? null], db);
  return row ?? null;
}

const unsubscribePage = (token: string) => `${env.siteUrl}/uitschrijven?token=${encodeURIComponent(token)}`;
const unsubscribeOneClick = (token: string) => `${functionsUrl()}/account/unsubscribe/one-click?token=${encodeURIComponent(token)}`;

/** Renders a template with variables into subject/html/text (no unsubscribe handling). */
export async function renderTemplate(key: string, varsIn: Record<string, unknown>, raw: Record<string, string> = {}, override?: { subject?: string; body?: string }) {
  const t = await one<any>(`select * from email_templates where key = $1`, [key]);
  if (!t) throw new Error(`Onbekende template ${key}`);
  const s = await getSettings();
  const expand = (v: unknown) => (typeof v === 'string' ? v.replaceAll('{{site_url}}', env.siteUrl) : (v as any));
  const vars: Record<string, string | number> = { winkel: s.store.name, telefoon: s.store.phone, site_url: env.siteUrl };
  for (const [k, v] of Object.entries(varsIn)) vars[k] = expand(v);
  const subject = fill(override?.subject ?? t.subject, vars, {}, false);
  const { html: inner, text } = renderBody(override?.body !== undefined ? expand(override.body) : t.body, vars, raw);
  return { template: t, subject, inner, text };
}

/** Renders a queued message (template + vars) into subject/html/text. */
export async function renderMessage(m: any) {
  // A campaign stores its own subject/body on each message (__subject/__body), so later edits don't change queued mail.
  const { __subject, __body, ...rest } = (m.vars ?? {}) as Record<string, any>;
  const r = await renderTemplate(m.template_key, rest, m.raw_vars ?? {}, {
    subject: typeof __subject === 'string' ? __subject : undefined, body: typeof __body === 'string' ? __body : undefined });
  let unsubscribe: { page: string; oneClick: string } | null = null;
  if (r.template.is_marketing && m.customer_id) {
    const c = await one<any>(`select unsubscribe_token from customers where id = $1`, [m.customer_id]);
    if (c) unsubscribe = { page: unsubscribePage(c.unsubscribe_token), oneClick: unsubscribeOneClick(c.unsubscribe_token) };
  }
  const html = await wrapLayout(r.inner, { unsubscribeUrl: unsubscribe?.page, preheader: r.subject });
  return { subject: r.subject, html, text: r.text + `\n\n— ${(await getSettings()).store.name}` + (unsubscribe ? `\nAfmelden: ${unsubscribe.page}` : ''),
    isMarketing: !!r.template.is_marketing, unsubscribe };
}

/** A Resend API error. `permanent` = sending the same message again will fail again (do not retry). */
export class SendError extends Error {
  constructor(message: string, public permanent: boolean, public status = 0) { super(message); }
}

function explainResend(status: number, name: string, message: string): SendError {
  const msg = message || `HTTP ${status}`;
  if (status === 403 && /domain|verif/i.test(msg)) return new SendError(`Afzenderdomein niet geverifieerd in Resend (controleer EMAIL_FROM en Resend → Domains): ${msg}`, true, status);
  if (status === 401 || (status === 403 && /api.?key/i.test(name + msg))) return new SendError(`Resend weigert de API-sleutel (RESEND_API_KEY): ${msg}`, true, status);
  if (status === 429 && /quota/i.test(name)) return new SendError(`Resend-quotum bereikt: ${msg}`, false, status);
  if (status === 429 || status >= 500 || name === 'concurrent_idempotent_requests' || name === 'resource_locked') return new SendError(`Tijdelijke fout bij Resend: ${msg}`, false, status);
  if (status === 409 && name === 'invalid_idempotent_request') return new SendError(`Resend: ${msg}`, true, status);
  if (status >= 400 && status < 500) return new SendError(`Resend weigert het bericht: ${msg}`, true, status);
  return new SendError(`Resend: ${msg}`, false, status);
}

interface Content { subject: string; html: string; text: string; unsubscribe?: { page: string; oneClick: string } | null }

async function sendViaResend(id: string, to: string, r: Content, timeoutMs = 10_000): Promise<string> {
  const headers: Record<string, string> = {};
  if (r.unsubscribe) {
    headers['List-Unsubscribe'] = `<${r.unsubscribe.oneClick}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  let res: Response;
  try {
    res = await fetch(`${env.resendApiUrl}/emails`, {
      method: 'POST',
      // The message id is the idempotency key: a retry after a network error can never send the e-mail twice.
      headers: { authorization: `Bearer ${env.resendApiKey}`, 'content-type': 'application/json', 'idempotency-key': `nd-${id}`, 'user-agent': 'nachtdraken-email/1.0' },
      body: JSON.stringify({
        from: env.emailFrom, to: [to], subject: r.subject, html: r.html, text: r.text, headers,
        ...(env.emailReplyTo ? { reply_to: env.emailReplyTo } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new SendError(`Resend niet bereikbaar: ${(e as Error).message}`, false);
  }
  const b: any = await res.json().catch(() => ({}));
  if (!res.ok) throw explainResend(res.status, String(b?.name ?? ''), String(b?.message ?? ''));
  if (!b?.id) throw new SendError('Resend gaf geen bericht-id terug', false, res.status);
  return b.id as string;
}

/** Which provider sends: Resend (API key set), an SMTP mailbox such as Gmail (SMTP_* set), or none ('log'). */
export const emailProviderName = (): 'resend' | 'smtp' | 'log' =>
  env.resendApiKey ? 'resend' : env.smtpHost && env.smtpUser && env.smtpPass ? 'smtp' : 'log';
const NO_PROVIDER = 'Geen e-mailprovider ingesteld (RESEND_API_KEY of SMTP_HOST/SMTP_USER/SMTP_PASSWORD ontbreekt)';

function explainSmtp(e: SmtpError): SendError {
  const host = env.smtpHost;
  if (e.code === 0) return new SendError(`Tijdelijke fout: ${e.message}`, false);
  if (e.code === 535 || e.code === 534 || e.code === 530)
    return new SendError(`${host} weigert de inlog (controleer SMTP_USER en SMTP_PASSWORD; bij Gmail een app-wachtwoord): ${e.message}`, true, e.code);
  if (e.enhanced === '5.4.5' || /quota|limit exceeded|daily/i.test(e.message))
    return new SendError(`Verzendquotum van ${host} bereikt (Gmail: ±500 per dag), later opnieuw: ${e.message}`, false, e.code);
  if (e.code >= 400 && e.code < 500) return new SendError(`Tijdelijke fout bij ${host}: ${e.message}`, false, e.code);
  if (/^Ontvanger/.test(e.message)) return new SendError(`${host} weigert het e-mailadres: ${e.message}`, true, e.code);
  return new SendError(`${host} weigert het bericht: ${e.message}`, true, e.code);
}

async function sendViaSmtp(id: string, to: string, r: Content, timeoutMs: number): Promise<string> {
  const messageId = `<${id}@nachtdraken.mail>`;
  const headers: Record<string, string> = {};
  if (r.unsubscribe) {
    headers['List-Unsubscribe'] = `<${r.unsubscribe.oneClick}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  try {
    await smtpSend({ host: env.smtpHost, port: env.smtpPort, secure: env.smtpSecure, user: env.smtpUser, pass: env.smtpPass },
      { from: env.emailFrom, to, replyTo: env.emailReplyTo || undefined, subject: r.subject, html: r.html, text: r.text, headers, messageId }, timeoutMs);
  } catch (e) {
    if (e instanceof SmtpError) throw explainSmtp(e);
    throw new SendError(`SMTP-fout: ${(e as Error).message}`, false);
  }
  return messageId;
}

/** Sends through the configured provider; returns the provider's message id. */
function sendMessage(id: string, to: string, r: Content, timeoutMs = 10_000) {
  return emailProviderName() === 'resend' ? sendViaResend(id, to, r, timeoutMs) : sendViaSmtp(id, to, r, timeoutMs);
}

/** Why an address must not be mailed (invalid, or an earlier hard bounce/complaint), or null. */
async function blockReason(to: string): Promise<string | null> {
  if (!EMAIL_RE.test(to)) return 'Ongeldig e-mailadres';
  const prev = await one<any>(
    `select status, error from email_logs where lower(to_email) = lower($1) and status in ('bounced','complained')
       and created_at > now() - interval '180 days' order by created_at desc limit 1`, [to]);
  if (prev?.status === 'complained') return 'Ontvanger heeft eerder een e-mail als spam gemarkeerd';
  if (prev?.status === 'bounced' && !/tempor/i.test(prev.error ?? '')) return 'Adres gaf eerder een harde bounce (bestaat niet of weigert mail)';
  return null;
}

const backoffMinutes = (attempt: number, quota: boolean) => (quota ? 240 : Math.min(2 ** attempt, 60));

/** Sends due messages. `ids` restricts the batch (used to send a confirmation immediately). */
export async function processEmailQueue(limit = 20, ids?: string[]) {
  const batch = await q<any>(
    `update email_logs set status = 'sending', attempts = attempts + 1
      where id in (select id from email_logs where status = 'queued' and send_after <= now() ${ids ? 'and id = any($2::uuid[])' : ''}
                    order by send_after, created_at limit $1 for update skip locked)
      returning *`, ids ? [limit, ids] : [limit]);
  batch.sort((a, b) => +new Date(a.send_after) - +new Date(b.send_after) || +new Date(a.created_at) - +new Date(b.created_at));
  let sent = 0;
  for (const m of batch) {
    try {
      // Auth e-mails were rendered when Supabase asked for them (their link is only in secure_content).
      const r: Content & { isMarketing?: boolean } = m.secure_content ?? (await renderMessage(m));
      if (r.isMarketing) {
        const c = m.customer_id ? await one<any>(`select marketing_consent from customers where id = $1`, [m.customer_id]) : null;
        if (!c?.marketing_consent) {
          await q(`update email_logs set status = 'skipped', error = 'Toestemming ingetrokken voor verzending' where id = $1`, [m.id]);
          continue;
        }
        // A mailbox such as Gmail allows ±500 mails a day. Marketing never uses more than SMTP_MARKETING_DAILY of it,
        // so order and account e-mails always have room. The rest of a campaign waits for the next day.
        if (emailProviderName() === 'smtp') {
          const used = (await one<{ n: number }>(`select count(*)::int n from email_logs l join email_templates t on t.key = l.template_key
                                                  where t.is_marketing and l.sent_at > now() - interval '24 hours'`))!.n;
          if (used >= env.smtpMarketingDaily) {
            await q(`update email_logs set status = 'queued', attempts = attempts - 1, send_after = now() + interval '1 hour',
                       error = 'Wacht op ruimte in het dagelijkse verzendlimiet (marketing)' where id = $1`, [m.id]);
            continue;
          }
        }
      }
      const stored = m.secure_content ? { subject: m.subject, html: m.html, text: m.text_body } : r;
      const blocked = await blockReason(m.to_email);
      if (blocked) {
        await q(`update email_logs set status = 'failed', subject = $2, html = $3, text_body = $4, error = $5, secure_content = null where id = $1`,
          [m.id, stored.subject, stored.html, stored.text, blocked]);
        continue;
      }
      if (emailProviderName() === 'log') {
        await q(`update email_logs set status = 'logged', subject = $2, html = $3, text_body = $4, sent_at = now(), secure_content = null,
                   error = $5 where id = $1`, [m.id, stored.subject, stored.html, stored.text, NO_PROVIDER]);
        continue;
      }
      const pid = await sendMessage(m.id, m.to_email, r);
      await q(`update email_logs set status = 'sent', subject = $2, html = $3, text_body = $4, sent_at = now(), provider_message_id = $5, error = null,
                 secure_content = null, last_event = 'email.sent', last_event_at = now() where id = $1`,
        [m.id, stored.subject, stored.html, stored.text, pid]);
      sent++;
    } catch (e: any) {
      const permanent = e instanceof SendError && e.permanent;
      const giveUp = permanent || m.attempts >= MAX_ATTEMPTS;
      await q(`update email_logs set status = $2, error = $3, send_after = now() + make_interval(mins => $4),
                 secure_content = case when $2 = 'failed' then null else secure_content end where id = $1`,
        [m.id, giveUp ? 'failed' : 'queued', String(e?.message ?? e).slice(0, 500), backoffMinutes(m.attempts, /quotum/i.test(e?.message ?? ''))]);
      if (!(e instanceof SendError)) console.error('[email] send failed:', e?.message ?? e);
    }
  }
  return { processed: batch.length, sent };
}

/** Send now, without making the caller wait for the provider when the runtime supports background work. */
export function sendSoon(ids: (string | undefined | null)[]) {
  const list = ids.filter(Boolean) as string[];
  if (!list.length) return;
  const p = processEmailQueue(list.length, list).catch((e) => console.error('[email] direct send failed:', e?.message));
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(p);
  return p;
}

/**
 * Auth e-mail (Send Email Hook): render, log and send right away, because Supabase Auth waits for the answer.
 * `secret` holds the values that grant access (link, code): they are only in the e-mail itself. The log keeps a copy
 * with those values replaced, so staff can see that the mail was sent without being able to use the link.
 * Temporary provider trouble: the message stays queued and the worker retries it (the link stays valid meanwhile).
 */
export async function sendAuthEmail(o: { templateKey: string; to: string; customerId: string | null; vars: Record<string, string>; secret: Record<string, string> }) {
  const real = await renderTemplate(o.templateKey, { ...o.vars, ...o.secret });
  const hidden = Object.fromEntries(Object.keys(o.secret).map((k) => [k, k === 'code' ? '••••••' : '#']));
  const shown = await renderTemplate(o.templateKey, { ...o.vars, ...hidden });
  const content: Content = { subject: real.subject, html: await wrapLayout(real.inner, { preheader: real.subject }), text: real.text };
  const log = { subject: shown.subject, html: await wrapLayout(shown.inner, { preheader: shown.subject }), text: shown.text.replace(/: #$/gm, ': [beveiligde link, niet bewaard]') };
  const row = (await one<{ id: string }>(
    `insert into email_logs (template_key, to_email, customer_id, vars, status, attempts, subject, html, text_body, secure_content)
     values ($1,$2,$3,$4,'sending',1,$5,$6,$7,$8) returning id`,
    [o.templateKey, o.to.trim().toLowerCase(), o.customerId, JSON.stringify(o.vars), log.subject, log.html, log.text, JSON.stringify(content)]))!;
  const blocked = await blockReason(o.to);
  if (blocked) {
    await q(`update email_logs set status = 'failed', error = $2, secure_content = null where id = $1`, [row.id, blocked]);
    throw new SendError(blocked, true);
  }
  if (emailProviderName() === 'log') {
    await q(`update email_logs set status = 'failed', error = $2, secure_content = null where id = $1`, [row.id, NO_PROVIDER]);
    throw new SendError('E-mailverzending is niet ingesteld.', true);
  }
  try {
    // Supabase gives the hook 5 seconds in total; leave room for the database work around it.
    const pid = await sendMessage(row.id, o.to, content, 3500);
    await q(`update email_logs set status = 'sent', sent_at = now(), provider_message_id = $2, secure_content = null, last_event = 'email.sent', last_event_at = now() where id = $1`, [row.id, pid]);
    return { id: row.id, delayed: false };
  } catch (e: any) {
    const permanent = e instanceof SendError && e.permanent;
    await q(`update email_logs set status = $2, error = $3, send_after = now() + interval '1 minute',
               secure_content = case when $2 = 'failed' then null else secure_content end where id = $1`,
      [row.id, permanent ? 'failed' : 'queued', String(e?.message ?? e).slice(0, 500)]);
    if (permanent) throw e;
    return { id: row.id, delayed: true };
  }
}

// ───── delivery status from Resend webhooks ─────
const RANK: Record<string, number> = { queued: 0, sending: 1, logged: 2, sent: 2, delivered: 3, failed: 4, bounced: 4, complained: 5 };

/** Applies a verified Resend event to the message it belongs to. Never moves a message back (a late "delivered"
 *  does not undo a bounce). Returns what happened, for the webhook log. */
export async function applyDeliveryEvent(type: string, data: any): Promise<string> {
  const pid = String(data?.email_id ?? '');
  if (!pid) return 'no_email_id';
  const m = await one<any>(`select id, status from email_logs where provider_message_id = $1`, [pid]);
  if (!m) return 'unknown_message';
  let next: string | null = null;
  let error: string | null = null;
  switch (type) {
    case 'email.sent': next = 'sent'; break;
    case 'email.delivered': next = 'delivered'; break;
    case 'email.bounced': {
      next = 'bounced';
      const b = data?.bounce ?? {};
      error = `Bounce (${b.type === 'Temporary' ? 'tijdelijk' : 'permanent'}${b.subType ? `, ${b.subType}` : ''}): ${b.message ?? 'het adres weigerde de e-mail'}`;
      break;
    }
    case 'email.complained': next = 'complained'; error = 'Ontvanger heeft de e-mail als spam gemarkeerd'; break;
    case 'email.failed': next = 'failed'; error = `Resend kon de e-mail niet versturen${data?.failed?.reason ? `: ${data.failed.reason}` : ''}`; break;
    case 'email.suppressed': next = 'bounced'; error = 'Adres staat bij Resend op de blokkadelijst (eerdere bounce of klacht)'; break;
    case 'email.delivery_delayed': error = 'Bezorging vertraagd: de ontvangende server nam de e-mail nog niet aan (Resend probeert het opnieuw)'; break;
  }
  const upgrade = next && (RANK[next] ?? 0) >= (RANK[m.status] ?? 0);
  await q(`update email_logs set last_event = $2, last_event_at = now(),
             status = case when $3::text is not null then $3 else status end,
             delivered_at = case when $3 = 'delivered' then coalesce(delivered_at, now()) else delivered_at end,
             error = coalesce($4, case when $3 = 'delivered' then null else error end)
           where id = $1`, [m.id, type, upgrade ? next : null, error]);
  return upgrade ? `status:${next}` : 'recorded';
}
