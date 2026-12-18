import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../lib/api';
import { dateTime, euro, formatPostcode, relative, time } from '../lib/format';
import { useDebounced } from '../lib/store';
import { Field, Icon, Modal, PageLoader, Spinner } from '../components/ui';
import { MoneyInput, ORDER_STATUS, PAY_STATUS, PageHead, StatusBadge, useAction } from './kit';
import { EmailHistory } from './EmailCenter';

const NEXT: Record<string, { s: string; l: string }> = {
  new: { s: 'preparing', l: 'Start klaarmaken' }, preparing: { s: 'ready', l: 'Klaar voor bezorging' },
  ready: { s: 'out_for_delivery', l: 'Meegeven aan bezorger' }, out_for_delivery: { s: 'delivered', l: 'Markeer als bezorgd' },
};
const BOARD = ['new', 'preparing', 'ready', 'out_for_delivery'];
const FILTERS = [
  { v: '', l: 'Alle' }, { v: 'new,preparing,ready,out_for_delivery', l: 'Actief' }, { v: 'delivered', l: 'Bezorgd' },
  { v: 'cancelled', l: 'Geannuleerd' }, { v: 'awaiting_payment,payment_failed', l: 'Niet betaald' },
];

export function Orders() {
  const [sp, setSp] = useSearchParams();
  const [view, setView] = useState<'board' | 'list'>(sp.get('status') ? 'list' : 'board');
  const [term, setTerm] = useState('');
  const q = useDebounced(term, 300);
  const status = sp.get('status') ?? '';
  const [page, setPage] = useState(0);
  const board = useQuery({ queryKey: ['admin', 'orders', 'board'], queryFn: () => api.get<any>(`/admin/orders?status=${BOARD.join(',')}&limit=200`), refetchInterval: 20_000, enabled: view === 'board' });
  const list = useQuery({ queryKey: ['admin', 'orders', status, q, page], queryFn: () => api.get<any>(`/admin/orders${qs({ status, q, limit: 50, offset: page * 50 })}`), enabled: view === 'list', refetchInterval: 30_000 });
  const advance = useAction((v: { id: string; status: string }) => api.post(`/admin/orders/${v.id}/status`, { status: v.status }), { ok: 'Status bijgewerkt', invalidate: [['admin']] });

  return (
    <div>
      <PageHead title="Bestellingen" sub="Nieuwe bestellingen verschijnen automatisch" actions={
        <div className="flex gap-1 rounded-full bg-kaart p-1 shadow-[var(--shadow-card)]">
          <button onClick={() => setView('board')} className={`rounded-full px-4 py-1.5 text-sm font-semibold ${view === 'board' ? 'bg-nacht text-white' : ''}`}>Bezorgbord</button>
          <button onClick={() => setView('list')} className={`rounded-full px-4 py-1.5 text-sm font-semibold ${view === 'list' ? 'bg-nacht text-white' : ''}`}>Lijst</button>
        </div>} />
      {view === 'board' ? (
        board.isLoading ? <PageLoader /> : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {BOARD.map((s) => {
              const orders = (board.data?.orders ?? []).filter((o: any) => o.status === s).reverse();
              return (
                <section key={s} className="rounded-2xl bg-tegel/70 p-3 min-h-40">
                  <h2 className="flex items-center justify-between px-1 pb-2 font-bold">{ORDER_STATUS[s].l}<span className="badge bg-kaart">{orders.length}</span></h2>
                  <div className="space-y-2">
                    {orders.map((o: any) => (
                      <div key={o.id} className="card p-3">
                        <Link to={`/beheer/bestellingen/${o.number}`} className="block">
                          <div className="flex justify-between text-sm"><span className="font-bold">{o.number}</span><span className="text-grijs">{time(o.created_at)}</span></div>
                          <p className="text-sm mt-1">{o.contact_name} · {o.item_count} art. · <strong>{euro(o.total_cents)}</strong></p>
                          <p className="text-xs text-grijs">{o.street} {o.house_number}{o.addition ? '-' + o.addition : ''}, {o.city}</p>
                          {o.estimated_delivery_at && <p className="text-xs mt-1">Verwacht: <strong>{time(o.estimated_delivery_at)}</strong></p>}
                          <div className="mt-1 flex flex-wrap gap-1">
                            {o.contains_age_restricted && <span className={`badge ${o.id_check_status === 'vereist' ? 'bg-gloed text-nacht' : 'bg-groen-soft text-groen'}`}>18+ {o.id_check_status === 'vereist' ? 'ID-check' : o.id_check_status}</span>}
                            {o.instructions && <span className="badge bg-maan">opmerking</span>}
                          </div>
                        </Link>
                        {s === 'out_for_delivery' && o.id_check_status === 'vereist'
                          ? <Link to={`/beheer/bestellingen/${o.number}`} className="btn-ghost btn-sm w-full mt-2">ID-controle vastleggen</Link>
                          : <button className="btn-dark btn-sm w-full mt-2" disabled={advance.isPending} onClick={() => advance.mutate({ id: o.id, status: NEXT[s].s })}>{NEXT[s].l} <Icon.Chevron size={14} /></button>}
                      </div>
                    ))}
                    {orders.length === 0 && <p className="px-1 text-sm text-grijs">Geen bestellingen</p>}
                  </div>
                </section>
              );
            })}
          </div>
        )
      ) : (
        <div className="card p-4">
          <div className="flex flex-wrap gap-2 mb-4">
            <input className="input input-sm max-w-xs" placeholder="Zoek op nummer, naam, e-mail, postcode…" value={term} onChange={(e) => { setTerm(e.target.value); setPage(0); }} />
            {FILTERS.map((f) => <button key={f.l} className={`chip ${status === f.v ? 'chip-active' : ''}`} onClick={() => { const n = new URLSearchParams(sp); if (f.v) n.set('status', f.v); else n.delete('status'); setSp(n); setPage(0); }}>{f.l}</button>)}
            {status && !FILTERS.some((f) => f.v === status) && <span className="chip chip-active">{ORDER_STATUS[status]?.l ?? status}</span>}
          </div>
          {list.isLoading ? <PageLoader /> : (
            <div className="overflow-x-auto -mx-4">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-grijs border-b border-lijn"><th className="px-4 py-2">Bestelling</th><th className="px-4">Klant</th><th className="px-4">Adres</th><th className="px-4">Status</th><th className="px-4">Betaling</th><th className="px-4 text-right">Totaal</th><th className="px-4">Geplaatst</th></tr></thead>
                <tbody className="divide-y divide-lijn">
                  {list.data?.orders.map((o: any) => (
                    <tr key={o.id} className="hover:bg-maan">
                      <td className="px-4 py-3"><Link to={`/beheer/bestellingen/${o.number}`} className="font-semibold hover:underline">{o.number}</Link></td>
                      <td className="px-4">{o.contact_name}{!o.registered && <span className="ml-1 text-xs text-grijs">(gast)</span>}</td>
                      <td className="px-4 text-grijs">{formatPostcode(o.postcode)} {o.city}</td>
                      <td className="px-4"><StatusBadge s={o.status} /></td>
                      <td className="px-4">{PAY_STATUS[o.payment_status]}</td>
                      <td className="px-4 text-right tabular-nums font-semibold">{euro(o.total_cents)}</td>
                      <td className="px-4 text-grijs whitespace-nowrap">{relative(o.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {list.data?.orders.length === 0 && <p className="p-6 text-center text-grijs">Geen bestellingen gevonden.</p>}
              <div className="flex items-center justify-between px-4 pt-4 text-sm"><span className="text-grijs">{list.data?.total ?? 0} bestellingen</span>
                <div className="flex gap-2"><button className="btn-ghost btn-sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Vorige</button><button className="btn-ghost btn-sm" disabled={(page + 1) * 50 >= (list.data?.total ?? 0)} onClick={() => setPage(page + 1)}>Volgende</button></div></div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function OrderDetail({ isAdmin }: { isAdmin: boolean }) {
  const { id } = useParams();
  const { data, isLoading } = useQuery({ queryKey: ['admin', 'order', id], queryFn: () => api.get<any>(`/admin/orders/${id}`), refetchInterval: 20_000 });
  const [note, setNote] = useState('');
  const [cancel, setCancel] = useState({ open: false, reason: '' });
  const [refund, setRefund] = useState<{ open: boolean; amount: number | null; reason: string; restock?: boolean }>({ open: false, amount: null, reason: '' });
  const inv = [['admin']];
  const status = useAction((s: string) => api.post(`/admin/orders/${data.order.id}/status`, { status: s }), { ok: 'Status bijgewerkt', invalidate: inv });
  const idCheck = useAction((r: string) => api.post(`/admin/orders/${data.order.id}/id-check`, { result: r }), { ok: 'ID-controle vastgelegd', invalidate: inv });
  const addNote = useAction(() => api.post(`/admin/orders/${data.order.id}/notes`, { body: note }), { ok: 'Notitie toegevoegd', invalidate: inv, onSuccess: () => setNote('') });
  const doCancel = useAction(() => api.post(`/admin/orders/${data.order.id}/cancel`, { reason: cancel.reason }), { ok: 'Bestelling geannuleerd', invalidate: inv, onSuccess: () => setCancel({ open: false, reason: '' }) });
  const doRefund = useAction(() => api.post(`/admin/orders/${data.order.id}/refund`, { amountCents: refund.amount, reason: refund.reason, restock: !!refund.restock }), { invalidate: inv, onSuccess: (r: any) => { setRefund({ open: false, amount: null, reason: '' }); alert(r?.refundStatus && r.refundStatus !== 'refunded' ? 'Terugbetaling aangevraagd bij de betaalprovider. De klant krijgt een bevestiging zodra die de terugbetaling heeft verwerkt.' : 'Terugbetaling verwerkt. De klant krijgt hiervan een bevestiging per e-mail.'); } });
  if (isLoading || !data) return <PageLoader />;
  const o = data.order;
  const pay = data.payments.at(-1);
  const refundable = o.total_cents - (pay?.refunded_cents ?? 0);
  const next = NEXT[o.status];
  return (
    <div>
      <Link to="/beheer/bestellingen" className="text-sm font-semibold text-grijs inline-flex items-center gap-1"><Icon.Back size={16} /> Bestellingen</Link>
      <PageHead title={`Bestelling ${o.number}`} sub={`Geplaatst op ${dateTime(o.created_at)}`} actions={<>
        {next && (next.s !== 'delivered' || o.id_check_status !== 'vereist') && <button className="btn-primary" disabled={status.isPending} onClick={() => status.mutate(next.s)}>{next.l}</button>}
        {!['delivered', 'cancelled'].includes(o.status) && <button className="btn-ghost" onClick={() => setCancel({ open: true, reason: '' })}>Annuleren</button>}
        {isAdmin && pay?.status === 'paid' && refundable > 0 && o.status !== 'cancelled' && <button className="btn-ghost" onClick={() => setRefund({ open: true, amount: refundable, reason: '' })}>Terugbetalen</button>}
      </>} />
      <div className="flex flex-wrap gap-2 mb-5"><StatusBadge s={o.status} /><span className="badge bg-kaart border border-lijn">Betaling: {PAY_STATUS[o.payment_status]}</span>{o.estimated_delivery_at && !['delivered', 'cancelled'].includes(o.status) && <span className="badge bg-kaart border border-lijn">Verwacht {time(o.estimated_delivery_at)}</span>}</div>

      {o.contains_age_restricted && (
        <div className={`mb-5 rounded-2xl p-4 border-2 ${o.id_check_status === 'vereist' ? 'border-gloed bg-gloed-soft' : o.id_check_status === 'geweigerd' ? 'border-rood bg-rood-soft' : 'border-groen bg-groen-soft'}`}>
          <p className="font-bold">18+-producten — ID-controle bij aflevering {o.id_check_status === 'vereist' ? 'verplicht' : o.id_check_status === 'gecontroleerd' ? 'uitgevoerd ✓' : 'mislukt'}</p>
          <p className="text-sm mt-1">Opgegeven geboortedatum: {o.declared_birth_date ?? '—'}. Controleer een geldig ID (paspoort, ID-kaart, rijbewijs). Geen kopie maken.
            {o.id_checked_at && <> Vastgelegd door {o.id_checked_by_name ?? 'medewerker'} op {dateTime(o.id_checked_at)}.</>}</p>
          {o.id_check_status === 'vereist' && ['ready', 'out_for_delivery'].includes(o.status) && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button className="btn-dark btn-sm" disabled={idCheck.isPending} onClick={() => idCheck.mutate('gecontroleerd')}>ID gecontroleerd: 18+ ✓</button>
              <button className="btn-danger btn-sm" disabled={idCheck.isPending} onClick={() => confirm('De 18+-producten worden niet afgegeven en automatisch terugbetaald. Doorgaan?') && idCheck.mutate('geweigerd')}>Geen geldig ID / onder 18</button>
            </div>
          )}
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-[1.5fr_1fr]">
        <div className="space-y-4">
          <section className="card p-5">
            <h2 className="font-bold mb-3">Producten</h2>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-lijn">
                {data.items.map((i: any) => (
                  <tr key={i.id}><td className="py-2 pr-2 font-bold w-10">{i.qty}×</td><td className="py-2">{i.name} <span className="text-grijs">{i.unit_label}</span>{i.age_restricted && <span className="badge bg-gloed ml-1">18+</span>}</td>
                    <td className="py-2 text-right text-grijs">{euro(i.unit_price_cents)}{i.unit_price_cents < i.original_price_cents && <s className="ml-1">{euro(i.original_price_cents)}</s>}</td><td className="py-2 text-right tabular-nums font-semibold">{euro(i.line_total_cents)}</td></tr>
                ))}
              </tbody>
            </table>
            <dl className="mt-3 border-t border-lijn pt-3 text-sm space-y-1">
              <div className="flex justify-between"><dt>Producten</dt><dd>{euro(o.items_total_cents)}</dd></div>
              {o.code_discount_cents > 0 && <div className="flex justify-between text-groen"><dt>Kortingscode {data.code?.code}</dt><dd>− {euro(o.code_discount_cents)}</dd></div>}
              {o.reward_discount_cents > 0 && <div className="flex justify-between text-groen"><dt>Beloning {data.reward?.name} ({o.points_redeemed} pt)</dt><dd>− {euro(o.reward_discount_cents)}</dd></div>}
              {o.deposit_total_cents > 0 && <div className="flex justify-between"><dt>Statiegeld</dt><dd>{euro(o.deposit_total_cents)}</dd></div>}
              <div className="flex justify-between"><dt>Bezorgkosten ({o.zone_name ?? '—'})</dt><dd>{euro(o.delivery_fee_cents)}</dd></div>
              <div className="flex justify-between text-base font-extrabold pt-1"><dt>Totaal</dt><dd>{euro(o.total_cents)}</dd></div>
              {o.points_to_earn > 0 && <p className="text-xs text-grijs pt-1">{o.registered ? `${o.points_to_earn} spaarpunten bij bezorging` : 'Gastbestelling: geen spaarpunten'}</p>}
            </dl>
          </section>
          <section className="card p-5">
            <h2 className="font-bold mb-3">Interne notities</h2>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (note.trim()) addNote.mutate(undefined); }}>
              <input className="input input-sm" placeholder="Notitie voor het team (niet zichtbaar voor klant)" value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn-dark btn-sm h-10" disabled={!note.trim() || addNote.isPending}>Toevoegen</button>
            </form>
            <ul className="mt-3 space-y-2">{data.notes.map((n: any) => <li key={n.id} className="rounded-xl bg-maan p-3 text-sm"><p>{n.body}</p><p className="text-xs text-grijs mt-1">{n.author_name} · {relative(n.created_at)}</p></li>)}</ul>
          </section>
          <section className="card p-5">
            <h2 className="font-bold mb-3">Geschiedenis</h2>
            <ol className="space-y-2 text-sm">{data.history.map((h: any) => <li key={h.id} className="flex gap-3"><span className="text-grijs w-36 shrink-0">{dateTime(h.created_at)}</span><span><strong>{h.label}</strong>{h.note ? ` — ${h.note}` : ''}{h.user_name ? <span className="text-grijs"> ({h.user_name})</span> : ''}</span></li>)}</ol>
          </section>
        </div>
        <div className="space-y-4">
          <section className="card p-5">
            <h2 className="font-bold mb-2">Klant</h2>
            <p className="font-semibold">{o.contact_name} {!o.registered && <span className="badge bg-tegel">gast</span>}</p>
            <p className="text-sm"><a href={`mailto:${o.contact_email}`} className="hover:underline">{o.contact_email}</a></p>
            <p className="text-sm"><a href={`tel:${o.contact_phone.replace(/\s/g, '')}`} className="hover:underline">{o.contact_phone}</a></p>
            <Link to={`/beheer/klanten/${o.customer_id}`} className="btn-ghost btn-sm mt-3">Klantprofiel</Link>
          </section>
          <section className="card p-5">
            <h2 className="font-bold mb-2">Bezorging</h2>
            <p className="text-[15px]">{o.street} {o.house_number}{o.addition ? '-' + o.addition : ''}<br />{formatPostcode(o.postcode)} {o.city}</p>
            <p className="text-sm text-grijs mt-1">{o.distance_m != null ? `${(o.distance_m / 1000).toFixed(1).replace('.', ',')} km van de winkel` : ''}</p>
            {o.instructions && <p className="mt-2 rounded-xl bg-gloed-soft p-3 text-sm">“{o.instructions}”</p>}
            {o.lat && <a className="btn-ghost btn-sm mt-3" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${o.lat}&mlon=${o.lng}#map=17/${o.lat}/${o.lng}`}><Icon.Pin size={15} /> Open kaart</a>}
            <p className="mt-3 text-xs text-grijs">Live volgen van bezorgers is nog niet gekoppeld (zie docs: driver-tracking).</p>
          </section>
          <section className="card p-5">
            <h2 className="font-bold mb-2">Betaling</h2>
            {data.payments.map((p: any) => (
              <div key={p.provider_payment_id} className="text-sm space-y-0.5">
                <p><strong>{PAY_STATUS[p.status] ?? p.status}</strong> · {p.method ?? o.payment_method} · {euro(p.amount_cents)}</p>
                {p.refunded_cents > 0 && <p className="text-rood">Terugbetaald: {euro(p.refunded_cents)}</p>}
                <p className="text-xs text-grijs">{p.provider === 'test' ? 'Testbetaling' : 'Mollie'} · {p.provider_payment_id}</p>
              </div>
            ))}
          </section>
          <section className="card p-5">
            <h2 className="font-bold mb-2">E-mails</h2>
            <EmailHistory emails={data.emails} isAdmin={isAdmin} />
          </section>
          {data.tickets.length > 0 && <section className="card p-5"><h2 className="font-bold mb-2">Klantvragen</h2>{data.tickets.map((t: any) => <Link key={t.id} to={`/beheer/klantenservice/${t.id}`} className="block text-sm hover:underline">#{t.number} {t.subject} ({t.status})</Link>)}</section>}
        </div>
      </div>

      <Modal open={cancel.open} onClose={() => setCancel({ open: false, reason: '' })} title="Bestelling annuleren">
        <p className="text-sm mb-3">{o.payment_status === 'paid' ? `Het betaalde bedrag (${euro(refundable)}) wordt automatisch teruggestort. ` : ''}Voorraad, kortingscode en ingewisselde punten worden teruggezet. De klant krijgt een annuleringsmail, en een aparte bevestiging zodra de terugbetaling is verwerkt.</p>
        <Field label="Reden (zichtbaar voor klant)" htmlFor="cr"><input id="cr" className="input" value={cancel.reason} onChange={(e) => setCancel({ ...cancel, reason: e.target.value })} placeholder="Bijv. product niet meer op voorraad" /></Field>
        <button className="btn-danger w-full mt-4" disabled={cancel.reason.trim().length < 3 || doCancel.isPending} onClick={() => doCancel.mutate(undefined)}>{doCancel.isPending ? <Spinner /> : 'Bestelling annuleren'}</button>
      </Modal>
      <Modal open={refund.open} onClose={() => setRefund({ open: false, amount: null, reason: '' })} title="Terugbetalen">
        <p className="text-sm mb-3">Maximaal {euro(refundable)}. Bij een volledige terugbetaling worden de verdiende spaarpunten ingetrokken, bij een gedeeltelijke naar verhouding. De klant krijgt een e-mail zodra de betaalprovider de terugbetaling heeft verwerkt.</p>
        <div className="space-y-3">
          <Field label="Bedrag" htmlFor="ra"><MoneyInput id="ra" value={refund.amount} onChange={(c) => setRefund({ ...refund, amount: c })} /></Field>
          <Field label="Reden" htmlFor="rr"><input id="rr" className="input" value={refund.reason} onChange={(e) => setRefund({ ...refund, reason: e.target.value })} placeholder="Bijv. product beschadigd geleverd" /></Field>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4 accent-vuur" checked={!!refund.restock} onChange={(e) => setRefund({ ...refund, restock: e.target.checked })} />
            <span>Producten zijn terug in de winkel: zet ze weer in de voorraad<span className="block text-xs text-grijs">Alleen aanvinken als de producten onbeschadigd terug zijn. Elke orderregel wordt maar één keer teruggeboekt.</span></span></label>
        </div>
        <button className="btn-danger w-full mt-4" disabled={!refund.amount || refund.amount > refundable || refund.reason.trim().length < 3 || doRefund.isPending} onClick={() => doRefund.mutate(undefined)}>{doRefund.isPending ? <Spinner /> : `${euro(refund.amount ?? 0)} terugbetalen`}</button>
      </Modal>
    </div>
  );
}
