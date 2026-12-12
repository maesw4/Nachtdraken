// E-mail: editable templates → outbox (email_logs) → worker → Resend.
// queueEmail stores template + variables; processEmailQueue renders and sends. Without RESEND_API_KEY messages are
// rendered and stored with status 'logged' (visible in the beheerpaneel) and nothing leaves the server.
// GDPR: marketing templates are only sent to customers with marketing consent; consent is checked when queueing AND
// again right before sending, and every marketing mail carries an unsubscribe link + List-Unsubscribe header.
import { one, pool, q, type Db } from './db.ts';
import { env, functionsUrl } from './env.ts';
import { escapeHtml, euro } from './format.ts';
import { getSettings } from './settings.ts';

export interface QueueOpts {
  templateKey: string; to: string; customerId?: string | null; orderId?: string | null;
  vars: Record<string, string | number>; rawVars?: Record<string, string>;
  dedupeKey?: string; sendAfter?: Date; force?: boolean;
}

function fill(tpl: string, vars: Record<string, string | number>, raw: Record<string, string>, html: boolean) {
  return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => {
    if (k in raw) return html ? raw[k]! : '';
    const v = vars[k];
    return v == null ? '' : html ? escapeHtml(String(v)) : String(v);
  });
}

/** Body syntax: blank line = paragraph, **bold**, [[Knoptekst|https://link]] = button, {{var}} = variable. */
export function renderBody(body: string, vars: Record<string, string | number>, raw: Record<string, string> = {}) {
  const htmlFilled = fill(body, vars, raw, true);
  const html = htmlFilled.split(/\n{2,}/).map((block) => {
    const btn = /^\s*\[\[([^|\]]+)\|([^\]]+)\]\]\s*$/.exec(block);
    if (btn) {
      const href = btn[2]!.trim();
      const safe = /^(https?:\/\/|mailto:|#)/.test(href) ? href : '#';
      return `<p style="margin:24px 0"><a href="${safe}" style="background:#E43B24;color:#fff;text-decoration:none;padding:14px 22px;border-radius:999px;font-weight:700;display:inline-block">${btn[1]!.trim()}</a></p>`;
    }
    if (/^\s*<(table|div)/.test(block)) return block;
    return `<p style="margin:0 0 16px;line-height:1.55">${block.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>')}</p>`;
  }).join('\n');
  const text = fill(body, vars, raw, false).replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$1: $2').replace(/\*\*/g, '');
  return { html, text };
}

export async function wrapLayout(inner: string, opts: { unsubscribeUrl?: string; preheader?: string } = {}) {
  const s = await getSettings();
  const addr = [s.store.street, `${s.store.postcode} ${s.store.city}`.trim()].filter(Boolean).join(', ');
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"></head>
<body style="margin:0;background:#F4F2EE;font-family:Inter,Helvetica,Arial,sans-serif;color:#151515">
<span style="display:none">${escapeHtml(opts.preheader ?? '')}</span>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F4F2EE;padding:24px 12px"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:20px;overflow:hidden">
<tr><td style="background:#101010;padding:22px 28px"><img src="${env.siteUrl}/brand/nachtdraken-logo-email-on-dark.png" width="150" height="30" alt="Nachtdraken" style="display:block;border:0;height:30px;width:150px;color:#fff;font-size:22px;font-weight:800"></td></tr>
<tr><td style="padding:28px;font-size:15px">${inner}</td></tr>
<tr><td style="padding:18px 28px;background:#EFECE6;font-size:12px;color:#5b5b5b;line-height:1.5">
${escapeHtml(s.store.name)}${addr ? ` · ${escapeHtml(addr)}` : ''}${s.store.kvk ? ` · KvK ${escapeHtml(s.store.kvk)}` : ''}<br>
Vragen? Antwoord op deze mail${s.store.phone ? ` of bel ${escapeHtml(s.store.phone)}` : ''}.
${opts.unsubscribeUrl ? `<br><a href="${opts.unsubscribeUrl}" style="color:#5b5b5b">Afmelden voor nieuws en aanbiedingen</a>` : ''}
</td></tr></table></td></tr></table></body></html>`;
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
    `insert into email_logs (template_key, to_email, customer_id, order_id, vars, raw_vars, status, dedupe_key, send_after, error)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (dedupe_key) do nothing returning id, status`,
    [o.templateKey, o.to, o.customerId ?? null, o.orderId ?? null, JSON.stringify(o.vars), JSON.stringify(o.rawVars ?? {}), status,
      o.dedupeKey ?? null, o.sendAfter ?? new Date(), error], db);
  return row ?? null;
}

export function itemsTableHtml(items: { name: string; qty: number; line_total_cents: number }[], totals: { label: string; cents: number; bold?: boolean }[]) {
  const rows = items.map((i) => `<tr><td style="padding:6px 0">${i.qty}× ${escapeHtml(i.name)}</td><td align="right">${euro(i.line_total_cents)}</td></tr>`).join('');
  const tot = totals.map((t) => `<tr><td style="padding:4px 0;${t.bold ? 'font-weight:800;font-size:16px' : 'color:#5b5b5b'}">${escapeHtml(t.label)}</td><td align="right" style="${t.bold ? 'font-weight:800;font-size:16px' : 'color:#5b5b5b'}">${t.cents < 0 ? '−' + euro(-t.cents) : euro(t.cents)}</td></tr>`).join('');
  return `<table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;border-top:1px solid #eee;border-bottom:1px solid #eee;margin:8px 0 20px">${rows}<tr><td colspan="2" style="border-top:1px solid #eee;height:6px"></td></tr>${tot}</table>`;
}

const unsubscribePage = (token: string) => `${env.siteUrl}/uitschrijven?token=${encodeURIComponent(token)}`;
const unsubscribeOneClick = (token: string) => `${functionsUrl()}/account/unsubscribe/one-click?token=${encodeURIComponent(token)}`;

/** Renders a queued message (template + vars) into subject/html/text. */
export async function renderMessage(m: any) {
  const t = await one<any>(`select * from email_templates where key = $1`, [m.template_key]);
  if (!t) throw new Error(`Onbekende template ${m.template_key}`);
  const s = await getSettings();
  const expand = (v: unknown) => (typeof v === 'string' ? v.replaceAll('{{site_url}}', env.siteUrl) : (v as any));
  const vars: Record<string, string | number> = { winkel: s.store.name, telefoon: s.store.phone, site_url: env.siteUrl };
  // A campaign stores its own subject/body on each message (__subject/__body), so later edits don't change queued mail.
  const { __subject, __body, ...rest } = (m.vars ?? {}) as Record<string, any>;
  for (const [k, v] of Object.entries(rest)) vars[k] = expand(v);
  let unsubscribe: { page: string; oneClick: string } | null = null;
  if (t.is_marketing && m.customer_id) {
    const c = await one<any>(`select unsubscribe_token from customers where id = $1`, [m.customer_id]);
    if (c) unsubscribe = { page: unsubscribePage(c.unsubscribe_token), oneClick: unsubscribeOneClick(c.unsubscribe_token) };
  }
  const subject = fill(typeof __subject === 'string' ? __subject : t.subject, vars, {}, false);
  const { html: inner, text } = renderBody(typeof __body === 'string' ? expand(__body) : t.body, vars, m.raw_vars ?? {});
  const html = await wrapLayout(inner, { unsubscribeUrl: unsubscribe?.page, preheader: subject });
  return { subject, html, text: text + (unsubscribe ? `\n\nAfmelden: ${unsubscribe.page}` : ''), isMarketing: !!t.is_marketing, unsubscribe };
}

async function sendViaResend(m: any, r: Awaited<ReturnType<typeof renderMessage>>): Promise<string> {
  const headers: Record<string, string> = {};
  if (r.unsubscribe) {
    headers['List-Unsubscribe'] = `<${r.unsubscribe.oneClick}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.resendApiKey}`, 'content-type': 'application/json', 'idempotency-key': m.id },
    body: JSON.stringify({
      from: env.emailFrom, to: [m.to_email], subject: r.subject, html: r.html, text: r.text, headers,
      ...(env.emailReplyTo ? { reply_to: env.emailReplyTo } : {}),
    }),
  });
  const b: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(b?.message ?? `Resend HTTP ${res.status}`);
  return b.id as string;
}

export const emailProviderName = () => (env.resendApiKey ? 'resend' : 'log');

/** Sends due messages. `ids` restricts the batch (used to send a confirmation immediately). */
export async function processEmailQueue(limit = 20, ids?: string[]) {
  const batch = await q<any>(
    `update email_logs set status = 'sending', attempts = attempts + 1
      where id in (select id from email_logs where status = 'queued' and send_after <= now() ${ids ? 'and id = any($2::uuid[])' : ''}
                    order by send_after limit $1 for update skip locked)
      returning *`, ids ? [limit, ids] : [limit]);
  let sent = 0;
  for (const m of batch) {
    try {
      const r = await renderMessage(m);
      if (r.isMarketing) {
        const c = m.customer_id ? await one<any>(`select marketing_consent from customers where id = $1`, [m.customer_id]) : null;
        if (!c?.marketing_consent) {
          await q(`update email_logs set status = 'skipped', error = 'Toestemming ingetrokken voor verzending' where id = $1`, [m.id]);
          continue;
        }
      }
      if (!env.resendApiKey) {
        await q(`update email_logs set status = 'logged', subject = $2, html = $3, text_body = $4, sent_at = now(),
                   error = 'Geen e-mailprovider ingesteld (RESEND_API_KEY ontbreekt)' where id = $1`, [m.id, r.subject, r.html, r.text]);
        continue;
      }
      const pid = await sendViaResend(m, r);
      await q(`update email_logs set status = 'sent', subject = $2, html = $3, text_body = $4, sent_at = now(), provider_message_id = $5, error = null where id = $1`,
        [m.id, r.subject, r.html, r.text, pid]);
      sent++;
    } catch (e: any) {
      const failed = m.attempts >= 5;
      await q(`update email_logs set status = $2, error = $3, send_after = now() + make_interval(mins => $4) where id = $1`,
        [m.id, failed ? 'failed' : 'queued', String(e?.message ?? e).slice(0, 500), 2 ** m.attempts]);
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
