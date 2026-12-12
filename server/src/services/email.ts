// E-mail: editable templates → queued messages (outbox) → worker → provider (Resend).
// Without RESEND_API_KEY messages are rendered and stored with status 'logged' so they can be
// inspected in the beheerpaneel, but nothing leaves the server.
import { one, q, type Db, pool } from '../db.js';
import { env } from '../env.js';
import { escapeHtml, euro } from '../lib/format.js';
import { getSettings } from './settings.js';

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
    if (btn) return `<p style="margin:24px 0"><a href="${btn[2]!.trim()}" style="background:#E43B24;color:#fff;text-decoration:none;padding:14px 22px;border-radius:999px;font-weight:700;display:inline-block">${btn[1]!.trim()}</a></p>`;
    if (/^\s*<(table|div)/.test(block)) return block;
    return `<p style="margin:0 0 16px;line-height:1.55">${block.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>')}</p>`;
  }).join('\n');
  const text = fill(body, vars, raw, false).replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$1: $2').replace(/\*\*/g, '');
  return { html, text };
}

export async function wrapLayout(inner: string, opts: { unsubscribeUrl?: string; preheader?: string } = {}) {
  const s = await getSettings();
  const addr = [s.store.street, `${s.store.postcode} ${s.store.city}`].filter(Boolean).join(', ');
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;background:#F7F5F0;font-family:Inter,Helvetica,Arial,sans-serif;color:#12122B">
<span style="display:none">${escapeHtml(opts.preheader ?? '')}</span>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F7F5F0;padding:24px 12px"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:20px;overflow:hidden">
<tr><td style="background:#101010;padding:22px 28px"><img src="${env.publicUrl}/brand/nachtdraken-logo-email-on-dark.png" width="150" height="30" alt="Nachtdraken" style="display:block;border:0;height:30px;width:150px;color:#fff;font-size:22px;font-weight:800"></td></tr>
<tr><td style="padding:28px;font-size:15px">${inner}</td></tr>
<tr><td style="padding:18px 28px;background:#F1EEE7;font-size:12px;color:#5b5b70;line-height:1.5">
${escapeHtml(s.store.name)} · ${escapeHtml(addr)}${s.store.kvk ? ` · KvK ${escapeHtml(s.store.kvk)}` : ''}<br>
Vragen? Antwoord op deze mail of bel ${escapeHtml(s.store.phone)}.
${opts.unsubscribeUrl ? `<br><a href="${opts.unsubscribeUrl}" style="color:#5b5b70">Afmelden voor nieuws en aanbiedingen</a>` : ''}
</td></tr></table></td></tr></table></body></html>`;
}

export async function queueEmail(o: QueueOpts, db: Db = pool): Promise<{ status: string } | null> {
  const t = await one<any>(`SELECT * FROM email_templates WHERE key = $1`, [o.templateKey], db);
  if (!t) throw new Error(`Unknown email template ${o.templateKey}`);
  if (!t.enabled && !o.force) return null;
  let unsubscribeUrl: string | undefined;
  let status = 'queued';
  if (t.is_marketing) {
    const c = o.customerId ? await one<any>(`SELECT marketing_consent, unsubscribe_token FROM customers WHERE id = $1`, [o.customerId], db) : null;
    if (!c?.marketing_consent) status = 'skipped'; // GDPR: no marketing without consent
    if (c) unsubscribeUrl = `${env.publicUrl}/uitschrijven?token=${c.unsubscribe_token}`;
  }
  const s = await getSettings(db);
  const vars = { winkel: s.store.name, telefoon: s.store.phone, site_url: env.publicUrl, ...o.vars };
  const subject = fill(t.subject, vars, {}, false);
  const { html: inner, text } = renderBody(t.body, vars, o.rawVars);
  const html = await wrapLayout(inner, { unsubscribeUrl, preheader: subject });
  const row = await one<{ status: string }>(
    `INSERT INTO email_messages (template_key, to_email, customer_id, order_id, subject, html, text_body, status, dedupe_key, send_after, error)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (dedupe_key) DO NOTHING RETURNING status`,
    [o.templateKey, o.to, o.customerId ?? null, o.orderId ?? null, subject, html,
      text + (unsubscribeUrl ? `\n\nAfmelden: ${unsubscribeUrl}` : ''), status, o.dedupeKey ?? null, o.sendAfter ?? new Date(),
      status === 'skipped' ? 'Geen toestemming voor marketingmail' : null], db);
  return row ?? null;
}

export function itemsTableHtml(items: { name: string; qty: number; line_total_cents: number }[], totals: { label: string; cents: number; bold?: boolean }[]) {
  const rows = items.map((i) => `<tr><td style="padding:6px 0">${i.qty}× ${escapeHtml(i.name)}</td><td align="right">${euro(i.line_total_cents)}</td></tr>`).join('');
  const tot = totals.map((t) => `<tr><td style="padding:4px 0;${t.bold ? 'font-weight:800;font-size:16px' : 'color:#5b5b70'}">${escapeHtml(t.label)}</td><td align="right" style="${t.bold ? 'font-weight:800;font-size:16px' : 'color:#5b5b70'}">${t.cents < 0 ? '−' + euro(-t.cents) : euro(t.cents)}</td></tr>`).join('');
  return `<table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;border-top:1px solid #eee;border-bottom:1px solid #eee;margin:8px 0 20px">${rows}<tr><td colspan="2" style="border-top:1px solid #eee;height:6px"></td></tr>${tot}</table>`;
}

// ───────────── Provider + worker ─────────────
async function sendViaResend(m: any): Promise<string> {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.resendApiKey}`, 'content-type': 'application/json', 'idempotency-key': m.id },
    body: JSON.stringify({ from: env.emailFrom, to: [m.to_email], subject: m.subject, html: m.html, text: m.text_body }),
  });
  const body: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body?.message ?? `Resend HTTP ${r.status}`);
  return body.id as string;
}

export const emailProviderName = () => (env.resendApiKey ? 'resend' : 'log');

export async function processEmailQueue(limit = 20) {
  const batch = await q<any>(
    `UPDATE email_messages SET status = 'sending', attempts = attempts + 1
      WHERE id IN (SELECT id FROM email_messages WHERE status = 'queued' AND send_after <= now()
                    ORDER BY send_after LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING *`, [limit]);
  for (const m of batch) {
    try {
      if (!env.resendApiKey) {
        await q(`UPDATE email_messages SET status = 'logged', sent_at = now(), error = 'Geen e-mailprovider ingesteld (RESEND_API_KEY ontbreekt)' WHERE id = $1`, [m.id]);
        continue;
      }
      const id = await sendViaResend(m);
      await q(`UPDATE email_messages SET status = 'sent', sent_at = now(), provider_message_id = $2, error = NULL WHERE id = $1`, [m.id, id]);
    } catch (e: any) {
      const failed = m.attempts >= 5;
      await q(`UPDATE email_messages SET status = $2, error = $3, send_after = now() + ($4 || ' minutes')::interval WHERE id = $1`,
        [m.id, failed ? 'failed' : 'queued', String(e?.message ?? e).slice(0, 500), String(2 ** m.attempts)]);
    }
  }
  return batch.length;
}
