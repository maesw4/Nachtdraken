// E-mailbeheer: overview (delivery figures + setup check), send log with filters, message details with delivery
// events, and the e-mail history shown on an order and on a customer. Data: /admin/email/* (admin-management).
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../lib/api';
import { dateTime } from '../lib/format';
import { Modal, PageLoader } from '../components/ui';
import { Stat, useAction } from './kit';

export const MSG_STATUS: Record<string, { l: string; c: string; hint: string }> = {
  queued: { l: 'In wachtrij', c: 'bg-gloed-soft', hint: 'Wacht op verzending (of op een nieuwe poging na een tijdelijke fout).' },
  sending: { l: 'Bezig', c: 'bg-gloed-soft', hint: 'Wordt op dit moment verstuurd.' },
  sent: { l: 'Verstuurd', c: 'bg-groen-soft text-groen', hint: 'De e-mailprovider (Gmail of Resend) heeft de e-mail aangenomen. Alleen Resend meldt daarna nog of hij is afgeleverd.' },
  delivered: { l: 'Afgeleverd', c: 'bg-groen-soft text-groen', hint: 'De mailserver van de ontvanger heeft de e-mail aangenomen.' },
  bounced: { l: 'Gebounced', c: 'bg-rood-soft text-rood', hint: 'De mailserver van de ontvanger weigerde de e-mail.' },
  complained: { l: 'Spammelding', c: 'bg-rood-soft text-rood', hint: 'De ontvanger markeerde de e-mail als spam. We mailen dit adres niet meer.' },
  failed: { l: 'Mislukt', c: 'bg-rood-soft text-rood', hint: 'Niet verstuurd. Zie de foutmelding.' },
  skipped: { l: 'Overgeslagen', c: 'bg-tegel', hint: 'Bewust niet verstuurd (bijvoorbeeld geen toestemming voor marketingmail).' },
  logged: { l: 'Alleen gelogd', c: 'bg-tegel', hint: 'Niet verstuurd: er is geen e-mailprovider (RESEND_API_KEY) ingesteld.' },
};

export const EmailStatus = ({ s }: { s: string }) => <span className={`badge ${MSG_STATUS[s]?.c ?? 'bg-tegel'}`} title={MSG_STATUS[s]?.hint}>{MSG_STATUS[s]?.l ?? s}</span>;

const RANGES = [[1, 'Vandaag'], [7, '7 dagen'], [30, '30 dagen'], [90, '90 dagen']] as const;

export function EmailOverview({ onOpen, onFilter }: { onOpen: (id: string) => void; onFilter: (status: string) => void }) {
  const [days, setDays] = useState(30);
  const { data, isLoading } = useQuery({ queryKey: ['admin', 'email-overview', days], queryFn: () => api.get<any>(`/admin/email/overview${qs({ days })}`), refetchInterval: 15_000 });
  if (isLoading || !data) return <PageLoader />;
  const c = data.counts, s = data.setup;
  const pct = (n: number) => (c.sent ? `${Math.round((n / c.sent) * 100)}% van verstuurd` : '—');
  return (
    <div className="space-y-4">
      <Setup s={s} />
      <div className="flex gap-2 flex-wrap">{RANGES.map(([d, l]) => <button key={d} className={`chip ${days === d ? 'chip-active' : ''}`} onClick={() => setDays(d)}>{l}</button>)}</div>
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <button className="text-left" onClick={() => onFilter('')}><Stat label="Verstuurd" value={c.sent} sub={c.logged ? `+ ${c.logged} alleen gelogd` : s.provider === 'smtp' ? 'via Gmail/SMTP' : 'naar Resend'} /></button>
        <button className="text-left" onClick={() => onFilter('delivered')}><Stat label="Afgeleverd" value={c.delivered} sub={pct(c.delivered)} /></button>
        <button className="text-left" onClick={() => onFilter('failed')}><Stat label="Mislukt" value={c.failed} sub="niet verstuurd" accent={c.failed > 0} /></button>
        <button className="text-left" onClick={() => onFilter('bounced')}><Stat label="Gebounced" value={c.bounced + c.complained} sub={c.complained ? `waarvan ${c.complained} spammelding` : pct(c.bounced)} accent={c.bounced + c.complained > 0} /></button>
        <button className="text-left" onClick={() => onFilter('pending')}><Stat label="In wachtrij" value={c.pending} sub={s.stuckQueued ? `${s.stuckQueued} wachten al > 5 min` : 'wordt verstuurd'} accent={s.stuckQueued > 0} /></button>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="card p-4 lg:col-span-2">
          <h2 className="font-bold mb-2">Recente activiteit</h2>
          <MessageTable rows={data.recent} onOpen={onOpen} compact />
        </div>
        <div className="card p-4">
          <h2 className="font-bold mb-2">Per soort e-mail</h2>
          {data.byType.length === 0 ? <p className="text-sm text-grijs">Nog geen e-mails in deze periode.</p> : (
            <ul className="text-sm divide-y divide-lijn">
              {data.byType.map((t: any) => (
                <li key={t.template_key} className="py-2 flex justify-between gap-2">
                  <span className="truncate">{t.name}</span>
                  <span className="whitespace-nowrap tabular-nums">{t.n}{t.problems > 0 && <span className="text-rood"> · {t.problems} probleem</span>}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/** What still needs to be configured, in plain words. Shows nothing once everything works. */
function Setup({ s }: { s: any }) {
  const items: [boolean, string, string][] = [
    [s.provider !== 'log', 'E-mailprovider gekoppeld', 'Zet de Gmail-gegevens (SMTP_HOST, SMTP_USER, SMTP_PASSWORD) of RESEND_API_KEY als Edge Function-secret (RESEND_SETUP.md). Tot die tijd worden e-mails alleen gelogd.'],
    [s.hookSecret, 'Account-mails via Nachtdraken (Send Email Hook)', `Zet in Supabase → Authentication → Hooks de Send Email Hook op ${s.hookUrl} en zet SEND_EMAIL_HOOK_SECRET.`],
    // Only Resend reports delivery; a mailbox like Gmail has no webhook (status stays "Verstuurd").
    ...(s.provider === 'resend' ? [[s.webhookSecret, 'Bezorgstatus via Resend-webhook', `Maak in Resend → Webhooks een endpoint ${s.webhookUrl} en zet RESEND_WEBHOOK_SECRET. Zonder webhook blijft de status op "Verstuurd".`] as [boolean, string, string]] : []),
  ];
  const open = items.filter(([ok]) => !ok);
  if (!open.length && !s.stuckQueued) return null;
  return (
    <div className="rounded-2xl bg-gloed-soft p-4 text-sm space-y-2">
      <p className="font-bold">Nog in te stellen</p>
      <ul className="space-y-1.5">
        {items.map(([ok, title, how]) => <li key={title} className="flex gap-2"><span aria-hidden>{ok ? '✓' : '•'}</span><span><b>{title}</b>{ok ? '' : `: ${how}`}</span></li>)}
        {s.stuckQueued > 0 && <li className="flex gap-2"><span aria-hidden>•</span><span><b>{s.stuckQueued} e-mails wachten al langer dan 5 minuten.</b> Draait de geplande e-mailtaak (supabase/cron.sql)?</span></li>}
      </ul>
      <p className="text-xs text-grijs">Afzender: {s.from}</p>
    </div>
  );
}

function MessageTable({ rows, onOpen, compact = false }: { rows: any[]; onOpen: (id: string) => void; compact?: boolean }) {
  if (!rows.length) return <p className="p-4 text-center text-sm text-grijs">Geen e-mails gevonden.</p>;
  return (
    <div className="overflow-x-auto -mx-4">
      <table className="w-full text-sm">
        <thead><tr className="text-left text-grijs border-b border-lijn"><th className="px-4 py-2">Tijd</th><th className="px-4">Soort</th><th className="px-4">Ontvanger</th>{!compact && <th className="px-4">Bestelling</th>}<th className="px-4">Status</th></tr></thead>
        <tbody className="divide-y divide-lijn">
          {rows.map((m) => (
            <tr key={m.id} className="hover:bg-maan cursor-pointer" onClick={() => onOpen(m.id)}>
              <td className="px-4 py-2 whitespace-nowrap text-grijs">{dateTime(m.created_at)}</td>
              <td className="px-4"><span className="font-semibold">{m.template_name ?? m.template_key ?? '—'}</span><span className="block text-xs text-grijs truncate max-w-64">{m.subject}</span></td>
              <td className="px-4 max-w-56 truncate">{m.to_email}</td>
              {!compact && <td className="px-4 whitespace-nowrap">{m.order_number ?? '—'}</td>}
              <td className="px-4"><EmailStatus s={m.status} />{m.error && <span className="block text-xs text-rood max-w-56 truncate" title={m.error}>{m.error}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function EmailLog({ initialStatus = '', onOpen }: { initialStatus?: string; onOpen: (id: string) => void }) {
  const [status, setStatus] = useState(initialStatus);
  const [template, setTemplate] = useState('');
  const [term, setTerm] = useState('');
  const tpl = useQuery({ queryKey: ['admin', 'email-templates'], queryFn: () => api.get<{ templates: any[] }>('/admin/email/templates') });
  const { data, isLoading } = useQuery({ queryKey: ['admin', 'email-messages', status, template, term], queryFn: () => api.get<any>(`/admin/email/messages${qs({ status, template, q: term })}`), refetchInterval: 10_000 });
  return (
    <div className="card p-4">
      <div className="flex flex-wrap gap-2 mb-3">
        <input className="input input-sm max-w-xs" placeholder="Ontvanger, onderwerp of bestelnummer…" value={term} onChange={(e) => setTerm(e.target.value)} />
        <select className="input input-sm w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Alle statussen</option><option value="problem">Alle problemen</option><option value="pending">In wachtrij of bezig</option>
          {Object.entries(MSG_STATUS).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}
        </select>
        <select className="input input-sm w-auto" value={template} onChange={(e) => setTemplate(e.target.value)}>
          <option value="">Alle soorten</option>{tpl.data?.templates.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
        </select>
      </div>
      {isLoading ? <PageLoader /> : <MessageTable rows={data?.messages ?? []} onOpen={onOpen} />}
    </div>
  );
}

const EVENT_LABELS: Record<string, string> = {
  'email.sent': 'Verstuurd door Resend', 'email.delivered': 'Afgeleverd bij de ontvanger', 'email.delivery_delayed': 'Bezorging vertraagd',
  'email.bounced': 'Gebounced', 'email.complained': 'Als spam gemarkeerd', 'email.failed': 'Verzending mislukt', 'email.suppressed': 'Geblokkeerd (blokkadelijst)',
  'email.opened': 'Geopend', 'email.clicked': 'Link aangeklikt',
};

export function EmailDetail({ id, onClose, isAdmin }: { id: string | null; onClose: () => void; isAdmin: boolean }) {
  const msg = useQuery({ queryKey: ['admin', 'email-message', id], queryFn: () => api.get<any>(`/admin/email/messages/${id}`), enabled: !!id });
  const [view, setView] = useState<'html' | 'text'>('html');
  const inv = [['admin', 'email-messages'], ['admin', 'email-overview'], ['admin', 'email-message', id ?? '']];
  const retry = useAction(() => api.post(`/admin/email/messages/${id}/retry`, {}), { ok: 'Opnieuw in de wachtrij gezet', invalidate: inv });
  const resend = useAction(() => api.post<any>(`/admin/email/messages/${id}/resend`, {}), {
    invalidate: inv, onSuccess: (r) => alert(r.status === 'failed' ? `Opnieuw versturen mislukt: ${r.error}` : 'Er is een nieuwe kopie verstuurd. Alleen de e-mail is opnieuw verstuurd; er is verder niets aan de bestelling of de punten veranderd.'),
  });
  const m = msg.data;
  return (
    <Modal open={!!id} onClose={onClose} title={m?.subject ?? 'E-mail'} wide>
      {!m ? <PageLoader /> : (
        <div className="space-y-4">
          <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-grijs">Status</dt><dd><EmailStatus s={m.status} /> <span className="text-xs text-grijs">{MSG_STATUS[m.status]?.hint}</span></dd>
            <dt className="text-grijs">Ontvanger</dt><dd>{m.to_email}</dd>
            <dt className="text-grijs">Soort</dt><dd>{m.template_name ?? m.template_key}</dd>
            {m.order_number && <><dt className="text-grijs">Bestelling</dt><dd><Link className="underline" to={`/beheer/bestellingen/${m.order_number}`} onClick={onClose}>{m.order_number}</Link></dd></>}
            {m.customer_id && <><dt className="text-grijs">Klant</dt><dd><Link className="underline" to={`/beheer/klanten/${m.customer_id}`} onClick={onClose}>{m.customer_name || 'Bekijk klant'}</Link></dd></>}
            <dt className="text-grijs">Aangemaakt</dt><dd>{dateTime(m.created_at)}</dd>
            <dt className="text-grijs">Verstuurd</dt><dd>{m.sent_at ? dateTime(m.sent_at) : '—'}{m.attempts > 1 && <span className="text-xs text-grijs"> · {m.attempts} pogingen</span>}</dd>
            {m.delivered_at && <><dt className="text-grijs">Afgeleverd</dt><dd>{dateTime(m.delivered_at)}</dd></>}
            {m.error && <><dt className="text-grijs">Fout</dt><dd className="text-rood">{m.error}</dd></>}
            {m.provider_message_id && <><dt className="text-grijs">Bericht-ID</dt><dd className="font-mono text-xs break-all">{m.provider_message_id}</dd></>}
            {m.resent_from && <><dt className="text-grijs">Kopie van</dt><dd className="text-xs">een eerder bericht (handmatig opnieuw verstuurd)</dd></>}
          </dl>
          {m.events.length > 0 && (
            <div>
              <p className="font-bold text-sm mb-1">Bezorging (Resend)</p>
              <ol className="text-sm space-y-1">{m.events.map((e: any, i: number) => <li key={i} className="flex gap-3"><span className="text-grijs whitespace-nowrap">{dateTime(e.received_at)}</span><span>{EVENT_LABELS[e.type] ?? e.type}{e.payload?.data?.bounce?.message ? `: ${e.payload.data.bounce.message}` : ''}</span></li>)}</ol>
            </div>
          )}
          {m.resends.length > 0 && <p className="text-xs text-grijs">Handmatig opnieuw verstuurd: {m.resends.map((r: any) => `${dateTime(r.created_at)} (${MSG_STATUS[r.status]?.l ?? r.status})`).join(', ')}</p>}
          {String(m.template_key ?? '').startsWith('auth_') && <p className="rounded-xl bg-maan p-3 text-xs text-grijs">Dit is een account-e-mail. De beveiligde link of code erin is alleen naar de klant gestuurd en hier vervangen; zo kan niemand via het beheerpaneel in een klantaccount komen.</p>}
          <div>
            <div className="flex gap-2 mb-2"><button className={`chip ${view === 'html' ? 'chip-active' : ''}`} onClick={() => setView('html')}>Weergave</button><button className={`chip ${view === 'text' ? 'chip-active' : ''}`} onClick={() => setView('text')}>Platte tekst</button></div>
            {m.html || m.text_body
              ? (view === 'html' ? <iframe title="E-mail" sandbox="" srcDoc={m.html ?? ''} className="w-full h-[520px] rounded-xl border border-lijn bg-[#0B0B0C]" />
                : <pre className="whitespace-pre-wrap text-sm rounded-xl border border-lijn p-3 max-h-[520px] overflow-auto">{m.text_body}</pre>)
              : <p className="text-sm text-grijs">Nog niet opgemaakt (wordt gemaakt bij verzending).</p>}
          </div>
          {isAdmin && (
            <div className="flex flex-wrap gap-2 justify-end">
              {m.status === 'failed' && !String(m.template_key ?? '').startsWith('auth_') && <button className="btn-ghost btn-sm" disabled={retry.isPending} onClick={() => retry.mutate(undefined)}>Opnieuw proberen</button>}
              {m.canResend && <button className="btn-primary btn-sm" disabled={resend.isPending} onClick={() => { if (confirm(`Een nieuwe kopie van deze e-mail versturen naar ${m.to_email}?`)) resend.mutate(undefined); }}>Opnieuw versturen</button>}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

/** Compact e-mail history for an order or a customer page. */
export function EmailHistory({ emails, isAdmin }: { emails: any[]; isAdmin: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!emails.length) return <p className="text-sm text-grijs">Nog geen e-mails.</p>;
  return (
    <>
      <ul className="divide-y divide-lijn text-sm">
        {emails.map((m) => (
          <li key={m.id}>
            <button className="w-full text-left py-2 flex items-start justify-between gap-3 hover:bg-maan rounded-lg px-1" onClick={() => setOpen(m.id)}>
              <span className="min-w-0"><span className="block truncate">{m.subject ?? m.template_key}</span><span className="block text-xs text-grijs">{dateTime(m.created_at)}{m.to_email ? ` · ${m.to_email}` : ''}</span>
                {m.error && <span className="block text-xs text-rood truncate">{m.error}</span>}</span>
              <EmailStatus s={m.status} />
            </button>
          </li>
        ))}
      </ul>
      <EmailDetail id={open} onClose={() => setOpen(null)} isAdmin={isAdmin} />
    </>
  );
}
