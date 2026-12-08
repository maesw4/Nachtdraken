import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../lib/api';
import { dateTime, relative } from '../lib/format';
import { Icon, PageLoader, Spinner } from '../components/ui';
import { PageHead, useAction } from './kit';

const ST: Record<string, { l: string; c: string }> = {
  open: { l: 'Open', c: 'bg-vuur text-white' },
  in_behandeling: { l: 'In behandeling', c: 'bg-gloed-soft text-gloed-inkt' },
  gesloten: { l: 'Gesloten', c: 'bg-tegel text-grijs' },
};
const CAT: Record<string, string> = { algemeen: 'Algemeen', bestelling: 'Bestelling', bezorging: 'Bezorging', betaling: 'Betaling', account: 'Account', spaarpunten: 'Spaarpunten', klacht: 'Klacht' };

export function Support() {
  const [status, setStatus] = useState('');
  const { data, isLoading } = useQuery({ queryKey: ['admin', 'support', status], queryFn: () => api.get<{ tickets: any[] }>(`/admin/support${qs({ status })}`), refetchInterval: 30_000 });
  return (
    <div>
      <PageHead title="Klantenservice" sub="Vragen via het contactformulier. Antwoorden gaan per e-mail naar de klant." />
      <div className="flex gap-2 mb-4">
        {[['', 'Alle'], ['open', 'Open'], ['in_behandeling', 'In behandeling'], ['gesloten', 'Gesloten']].map(([k, l]) => <button key={k} className={`chip ${status === k ? 'chip-active' : ''}`} onClick={() => setStatus(k)}>{l}</button>)}
      </div>
      {isLoading ? <PageLoader /> : !data?.tickets.length ? <div className="card p-8 text-center text-grijs">Geen klantvragen.</div> : (
        <div className="card divide-y divide-lijn">
          {data.tickets.map((t) => (
            <Link key={t.id} to={`/beheer/klantenservice/${t.id}`} className="flex gap-4 p-4 hover:bg-maan">
              <div className="flex-1 min-w-0">
                <p className="font-semibold truncate">#{t.number} · {t.subject}</p>
                <p className="text-sm text-grijs truncate">{t.name} · {CAT[t.category] ?? t.category}{t.order_number ? ` · ${t.order_number}` : ''}</p>
                <p className="text-sm text-grijs truncate mt-0.5">{t.last_message}</p>
              </div>
              <div className="text-right shrink-0">
                <span className={`badge ${ST[t.status]?.c}`}>{ST[t.status]?.l}</span>
                <p className="text-xs text-grijs mt-1">{relative(t.updated_at)}</p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function SupportDetail() {
  const { id } = useParams();
  const key = ['admin', 'support-ticket', id!];
  const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => api.get<any>(`/admin/support/${id}`) });
  const [reply, setReply] = useState('');
  const inv = [key, ['admin', 'support'], ['admin', 'counts']];
  const send = useAction((close: boolean) => api.post(`/admin/support/${id}/reply`, { body: reply, close }), { ok: 'Antwoord verstuurd', invalidate: inv, onSuccess: () => setReply('') });
  const setStatus = useAction((status: string) => api.patch(`/admin/support/${id}`, { status }), { ok: 'Status bijgewerkt', invalidate: inv });
  if (isLoading || !data) return <PageLoader />;
  const t = data.ticket;
  return (
    <div className="max-w-3xl">
      <Link to="/beheer/klantenservice" className="text-sm font-semibold text-grijs inline-flex items-center gap-1"><Icon.Back size={16} /> Klantenservice</Link>
      <PageHead title={`#${t.number} · ${t.subject}`} sub={<>Ontvangen {dateTime(t.created_at)} · {CAT[t.category] ?? t.category}</>} actions={
        <select className="input input-sm w-auto" value={t.status} onChange={(e) => setStatus.mutate(e.target.value)}>{Object.entries(ST).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}</select>
      } />
      <div className="card p-4 mb-4 text-sm flex flex-wrap gap-x-6 gap-y-1">
        <span><span className="text-grijs">Klant:</span> {t.customer_id ? <Link className="underline" to={`/beheer/klanten/${t.customer_id}`}>{t.name}</Link> : t.name}</span>
        <span><span className="text-grijs">E-mail:</span> <a className="underline" href={`mailto:${t.email}`}>{t.email}</a></span>
        {t.phone && <span><span className="text-grijs">Telefoon:</span> <a className="underline" href={`tel:${t.phone}`}>{t.phone}</a></span>}
        {t.order_number && <span><span className="text-grijs">Bestelling:</span> <Link className="underline" to={`/beheer/bestellingen/${t.order_id}`}>{t.order_number}</Link></span>}
      </div>
      <div className="space-y-3">
        {data.messages.map((m: any) => (
          <div key={m.id} className={`rounded-2xl p-4 ${m.from_staff ? 'bg-nacht text-white ml-8' : 'bg-kaart shadow-[var(--shadow-card)] mr-8'}`}>
            <p className={`text-xs mb-1 ${m.from_staff ? 'text-white/60' : 'text-grijs'}`}>{m.from_staff ? (m.staff_name ?? 'Medewerker') : t.name} · {dateTime(m.created_at)}</p>
            <p className="whitespace-pre-wrap text-[15px]">{m.body}</p>
          </div>
        ))}
      </div>
      <form className="card p-4 mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); send.mutate(false); }}>
        <textarea className="input" rows={5} placeholder={`Antwoord aan ${t.name.split(' ')[0]}…`} value={reply} onChange={(e) => setReply(e.target.value)} />
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" disabled={reply.trim().length < 2 || send.isPending}>{send.isPending ? <Spinner /> : 'Versturen'}</button>
          <button type="button" className="btn-ghost" disabled={reply.trim().length < 2 || send.isPending} onClick={() => send.mutate(true)}>Versturen en sluiten</button>
        </div>
        <p className="text-xs text-grijs">De klant ontvangt je antwoord per e-mail vanaf het winkeladres.</p>
      </form>
    </div>
  );
}
