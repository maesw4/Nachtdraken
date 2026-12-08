import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../lib/api';
import { dateShort, dateTime, euro, relative } from '../lib/format';
import { useDebounced } from '../lib/store';
import { Field, Icon, PageLoader, Spinner } from '../components/ui';
import { PageHead, Stat, StatusBadge, useAction } from './kit';

export const SEGMENTS: Record<string, { l: string; c: string }> = {
  nieuw: { l: 'Nieuw', c: 'bg-[#e0f2fe] text-[#075985] dark:bg-[#0c2536] dark:text-[#7dd3fc]' },
  terugkerend: { l: 'Terugkerend', c: 'bg-groen-soft text-groen' },
  vip: { l: 'VIP', c: 'bg-gloed text-nacht' },
  grote_besteder: { l: 'Grote besteder', c: 'bg-vuur-soft text-vuur' },
  inactief: { l: 'Inactief', c: 'bg-tegel text-grijs' },
  geen_bestelling: { l: 'Nog geen bestelling', c: 'bg-tegel text-grijs' },
};
const SegBadge = ({ s }: { s: string }) => <span className={`badge ${SEGMENTS[s]?.c ?? 'bg-tegel'}`}>{SEGMENTS[s]?.l ?? s}</span>;

export function Customers() {
  const [term, setTerm] = useState('');
  const [segment, setSegment] = useState('');
  const [type, setType] = useState('');
  const [sort, setSort] = useState('recent');
  const [page, setPage] = useState(0);
  const q = useDebounced(term, 250);
  const { data, isLoading } = useQuery({
    queryKey: ['admin', 'customers', q, segment, type, sort, page],
    queryFn: () => api.get<any>(`/admin/customers${qs({ q, segment, type, sort, limit: 50, offset: page * 50 })}`),
    placeholderData: (p) => p,
  });
  return (
    <div>
      <PageHead title="Klanten" sub="Gastbestellingen en accounts op één plek. Gastprofielen worden pas aan een account gekoppeld na e-mailverificatie." />
      <div className="flex gap-2 overflow-x-auto no-scrollbar mb-4">
        <button className={`chip ${segment === '' ? 'chip-active' : ''}`} onClick={() => { setSegment(''); setPage(0); }}>Alle klanten</button>
        {Object.entries(SEGMENTS).map(([k, v]) => (
          <button key={k} className={`chip whitespace-nowrap ${segment === k ? 'chip-active' : ''}`} onClick={() => { setSegment(k); setPage(0); }}>{v.l} <span className="opacity-60">{data?.segmentCounts?.[k] ?? ''}</span></button>
        ))}
      </div>
      <div className="card p-4">
        <div className="flex flex-wrap gap-2 mb-4">
          <input className="input input-sm max-w-xs" placeholder="Naam, e-mail of telefoon…" value={term} onChange={(e) => { setTerm(e.target.value); setPage(0); }} />
          <select className="input input-sm w-auto" value={type} onChange={(e) => { setType(e.target.value); setPage(0); }}><option value="">Gasten + accounts</option><option value="registered">Alleen accounts</option><option value="guest">Alleen gasten</option></select>
          <select className="input input-sm w-auto" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="recent">Laatste bestelling</option><option value="spent">Meeste besteed</option><option value="orders">Meeste bestellingen</option><option value="points">Meeste punten</option><option value="created">Nieuwste klant</option><option value="name">Naam</option>
          </select>
          <span className="ml-auto self-center text-sm text-grijs">{data?.total ?? 0} klanten</span>
        </div>
        {isLoading ? <PageLoader /> : (
          <div className="overflow-x-auto -mx-4">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-grijs border-b border-lijn"><th className="px-4 py-2">Klant</th><th className="px-4">Type</th><th className="px-4 text-right">Bestellingen</th><th className="px-4 text-right">Besteed</th><th className="px-4 text-right">Gem.</th><th className="px-4">Laatste</th><th className="px-4 text-right">Punten</th><th className="px-4">Segment</th></tr></thead>
              <tbody className="divide-y divide-lijn">
                {data?.customers.map((c: any) => (
                  <tr key={c.id} className="hover:bg-maan">
                    <td className="px-4 py-2.5"><Link to={`/beheer/klanten/${c.id}`} className="font-semibold hover:underline">{c.name || '(geen naam)'}</Link><span className="block text-xs text-grijs">{c.email}{c.status === 'geblokkeerd' && <span className="text-rood"> · geblokkeerd</span>}</span></td>
                    <td className="px-4">{c.registered ? <span className="badge bg-nacht text-white">Account</span> : <span className="badge bg-tegel">Gast</span>}</td>
                    <td className="px-4 text-right tabular-nums">{c.order_count}</td>
                    <td className="px-4 text-right tabular-nums">{euro(c.total_spent_cents)}</td>
                    <td className="px-4 text-right tabular-nums text-grijs">{c.order_count ? euro(c.aovCents) : '—'}</td>
                    <td className="px-4 text-grijs whitespace-nowrap">{c.last_order_at ? relative(c.last_order_at) : '—'}</td>
                    <td className="px-4 text-right tabular-nums">{c.registered ? c.points_balance : '—'}</td>
                    <td className="px-4"><div className="flex flex-wrap gap-1">{c.segments.map((s: string) => <SegBadge key={s} s={s} />)}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data?.customers.length === 0 && <p className="p-6 text-center text-grijs">Geen klanten gevonden.</p>}
          </div>
        )}
        {(data?.total ?? 0) > 50 && (
          <div className="flex justify-end gap-2 mt-4">
            <button className="btn-ghost btn-sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Vorige</button>
            <span className="self-center text-sm text-grijs">Pagina {page + 1} van {Math.ceil(data.total / 50)}</span>
            <button className="btn-ghost btn-sm" disabled={(page + 1) * 50 >= data.total} onClick={() => setPage(page + 1)}>Volgende</button>
          </div>
        )}
      </div>
    </div>
  );
}

const PT_LABEL: Record<string, string> = { earn: 'Verdiend', redeem: 'Ingewisseld', redeem_reversal: 'Inwisseling teruggedraaid', earn_reversal: 'Verdiende punten teruggedraaid', adjustment: 'Handmatige correctie' };
const EMAIL_STATUS: Record<string, string> = { queued: 'In wachtrij', sending: 'Wordt verstuurd', sent: 'Verstuurd', failed: 'Mislukt', skipped: 'Overgeslagen', logged: 'Gelogd (geen provider)' };

export function CustomerDetail({ isAdmin }: { isAdmin: boolean }) {
  const { id } = useParams();
  const key = ['admin', 'customer', id!];
  const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => api.get<any>(`/admin/customers/${id}`) });
  const [tab, setTab] = useState<'orders' | 'points' | 'activity' | 'emails'>('orders');
  const [note, setNote] = useState('');
  const [adj, setAdj] = useState({ points: '', description: '' });
  const inv = [key, ['admin', 'customers']];
  const addNote = useAction(() => api.post(`/admin/customers/${id}/notes`, { body: note }), { ok: 'Notitie opgeslagen', invalidate: inv, onSuccess: () => setNote('') });
  const patch = useAction((b: any) => api.patch(`/admin/customers/${id}`, b), { ok: 'Klant bijgewerkt', invalidate: inv });
  const adjust = useAction(() => api.post(`/admin/customers/${id}/points`, { points: Number(adj.points), description: adj.description }), { ok: 'Punten aangepast', invalidate: inv, onSuccess: () => setAdj({ points: '', description: '' }) });
  if (isLoading || !data) return <PageLoader />;
  const c = data.customer;
  return (
    <div>
      <Link to="/beheer/klanten" className="text-sm font-semibold text-grijs inline-flex items-center gap-1"><Icon.Back size={16} /> Klanten</Link>
      <PageHead title={c.name || c.email} sub={<span className="inline-flex flex-wrap gap-1.5 items-center">{c.registered ? 'Account' : 'Gastprofiel'} · klant sinds {dateShort(c.created_at)} {c.segments.map((s: string) => <SegBadge key={s} s={s} />)}</span>}
        actions={<>
          {c.status === 'actief'
            ? <button className="btn-ghost text-rood" onClick={() => confirm('Klant blokkeren? Deze klant kan dan niet meer bestellen.') && patch.mutate({ status: 'geblokkeerd' })}>Blokkeren</button>
            : <button className="btn-ghost" onClick={() => patch.mutate({ status: 'actief' })}>Deblokkeren</button>}
        </>} />
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-5 mb-4">
        <Stat label="Bestellingen" value={c.order_count} />
        <Stat label="Totaal besteed" value={euro(c.total_spent_cents)} />
        <Stat label="Gem. bestelling" value={c.order_count ? euro(c.aovCents) : '—'} />
        <Stat label="Laatste bestelling" value={c.last_order_at ? relative(c.last_order_at) : '—'} />
        <Stat label="Spaarpunten" value={c.registered ? c.points_balance : '—'} sub={!c.registered ? 'Alleen met account' : undefined} accent />
      </div>
      <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
        <div className="card p-5 min-w-0">
          <div className="flex gap-2 mb-4 overflow-x-auto no-scrollbar">
            {([['orders', `Bestellingen (${data.orders.length})`], ['points', 'Puntenhistorie'], ['activity', 'Activiteit'], ['emails', 'E-mails']] as const).map(([k, l]) => <button key={k} className={`chip ${tab === k ? 'chip-active' : ''}`} onClick={() => setTab(k)}>{l}</button>)}
          </div>
          {tab === 'orders' && (data.orders.length ? (
            <table className="w-full text-sm"><tbody className="divide-y divide-lijn">
              {data.orders.map((o: any) => (
                <tr key={o.id}><td className="py-2"><Link className="font-semibold hover:underline" to={`/beheer/bestellingen/${o.id}`}>{o.number}</Link></td><td className="text-grijs">{dateTime(o.created_at)}</td><td><StatusBadge s={o.status} /></td><td className="text-right tabular-nums">{euro(o.total_cents)}</td></tr>
              ))}
            </tbody></table>
          ) : <p className="text-grijs text-sm">Nog geen bestellingen.</p>)}
          {tab === 'points' && (data.points.length ? (
            <table className="w-full text-sm"><tbody className="divide-y divide-lijn">
              {data.points.map((p: any) => (
                <tr key={p.id}><td className="py-2 text-grijs whitespace-nowrap pr-3">{dateShort(p.created_at)}</td><td><span className="font-medium">{PT_LABEL[p.type] ?? p.type}</span><span className="block text-xs text-grijs">{p.description}{p.order_number ? ` · ${p.order_number}` : ''}</span></td><td className={`text-right tabular-nums font-bold ${p.points > 0 ? 'text-groen' : 'text-rood'}`}>{p.points > 0 ? '+' : ''}{p.points}</td></tr>
              ))}
            </tbody></table>
          ) : <p className="text-grijs text-sm">Nog geen puntentransacties.</p>)}
          {tab === 'activity' && (data.events.length ? (
            <ul className="space-y-3 text-sm">{data.events.map((e: any) => <li key={e.id} className="flex gap-3"><span className="text-grijs whitespace-nowrap w-36 shrink-0">{dateTime(e.created_at)}</span><span>{e.summary}</span></li>)}</ul>
          ) : <p className="text-grijs text-sm">Geen activiteit.</p>)}
          {tab === 'emails' && (data.emails.length ? (
            <table className="w-full text-sm"><tbody className="divide-y divide-lijn">
              {data.emails.map((m: any) => <tr key={m.id}><td className="py-2 text-grijs whitespace-nowrap pr-3">{dateTime(m.created_at)}</td><td>{m.subject}</td><td className="text-right text-xs">{EMAIL_STATUS[m.status] ?? m.status}</td></tr>)}
            </tbody></table>
          ) : <p className="text-grijs text-sm">Nog geen e-mails.</p>)}
        </div>
        <div className="space-y-4">
          <section className="card p-5 text-sm space-y-2">
            <h2 className="font-bold text-base">Gegevens</h2>
            <p><span className="text-grijs">E-mail:</span> <a className="underline" href={`mailto:${c.email}`}>{c.email}</a> {c.registered && (c.email_verified_at ? <span className="badge bg-groen-soft text-groen">geverifieerd</span> : <span className="badge bg-gloed-soft">niet geverifieerd</span>)}</p>
            <p><span className="text-grijs">Telefoon:</span> {c.phone ? <a className="underline" href={`tel:${c.phone}`}>{c.phone}</a> : '—'}</p>
            {c.birth_date && <p><span className="text-grijs">Geboortedatum:</span> {dateShort(c.birth_date)}</p>}
            <p><span className="text-grijs">Marketing:</span> {c.marketing_consent ? <>toestemming ({c.marketing_consent_source ?? 'onbekend'}{c.marketing_consent_at ? `, ${dateShort(c.marketing_consent_at)}` : ''}) <button className="text-rood underline ml-1" onClick={() => confirm('Marketingtoestemming intrekken namens de klant?') && patch.mutate({ revokeMarketing: true })}>intrekken</button></> : 'geen toestemming'}</p>
            {data.addresses.length > 0 && <div><p className="text-grijs">Adressen:</p>{data.addresses.map((a: any) => <p key={a.id}>{a.street} {a.house_number}{a.addition ? `-${a.addition}` : ''}, {a.postcode} {a.city}{a.is_default ? ' (standaard)' : ''}</p>)}</div>}
            {data.unverifiedGuestProfiles.length > 0 && <p className="rounded-lg bg-gloed-soft p-2 text-xs">Er {data.unverifiedGuestProfiles.length === 1 ? 'is 1 gastprofiel' : `zijn ${data.unverifiedGuestProfiles.length} gastprofielen`} met hetzelfde e-mailadres. Die worden automatisch gekoppeld zodra de klant het e-mailadres verifieert.</p>}
          </section>
          {data.tickets.length > 0 && (
            <section className="card p-5 text-sm">
              <h2 className="font-bold text-base mb-2">Klantvragen</h2>
              {data.tickets.map((t: any) => <Link key={t.id} to={`/beheer/klantenservice/${t.id}`} className="flex justify-between py-1 hover:underline"><span>#{t.number} {t.subject}</span><span className="text-grijs">{t.status.replace('_', ' ')}</span></Link>)}
            </section>
          )}
          {isAdmin && c.registered && (
            <section className="card p-5">
              <h2 className="font-bold mb-3">Punten corrigeren</h2>
              <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); adjust.mutate(undefined); }}>
                <Field label="Aantal punten" hint="Negatief getal om af te schrijven. Het saldo kan niet onder 0 komen." htmlFor="ap"><input id="ap" className="input input-sm" type="number" required value={adj.points} onChange={(e) => setAdj({ ...adj, points: e.target.value })} /></Field>
                <Field label="Reden" htmlFor="ad"><input id="ad" className="input input-sm" required minLength={3} value={adj.description} onChange={(e) => setAdj({ ...adj, description: e.target.value })} placeholder="Bijv. compensatie late bezorging" /></Field>
                <button className="btn-dark btn-sm w-full" disabled={adjust.isPending}>{adjust.isPending ? <Spinner className="size-4" /> : 'Punten aanpassen'}</button>
              </form>
            </section>
          )}
          <section className="card p-5">
            <h2 className="font-bold mb-3">Interne notities</h2>
            <form onSubmit={(e) => { e.preventDefault(); addNote.mutate(undefined); }} className="flex gap-2 mb-3">
              <input className="input input-sm" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Notitie toevoegen…" />
              <button className="btn-dark btn-sm" disabled={!note.trim() || addNote.isPending}>Opslaan</button>
            </form>
            <ul className="space-y-2 text-sm">{data.notes.map((n: any) => <li key={n.id} className="rounded-lg bg-maan p-2"><p>{n.body}</p><p className="text-xs text-grijs mt-1">{n.author_name ?? 'Onbekend'} · {dateTime(n.created_at)}</p></li>)}</ul>
            {!data.notes.length && <p className="text-xs text-grijs">Notities zijn alleen zichtbaar voor medewerkers.</p>}
          </section>
        </div>
      </div>
    </div>
  );
}
