import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { DAYS, euro } from '../lib/format';
import { useCart, useConfig, useLocation2, useMe, useSetQty, useTitle } from '../lib/store';
import { CodeAndReward, FreeDeliveryBar, TotalsTable } from '../components/CartSummary';
import { Empty, ErrorBox, Icon, PageLoader, ProductImage } from '../components/ui';

export default function Cart() {
  useTitle('Winkelmandje');
  const { data, isLoading, error, refetch } = useCart();
  const { data: cfg } = useConfig();
  const { me } = useMe();
  const { loc } = useLocation2();
  const setQty = useSetQty();
  const nav = useNavigate();
  const qc = useQueryClient();
  if (isLoading) return <PageLoader />;
  if (error || !data) return <div className="container-x"><ErrorBox error={error} retry={refetch} /></div>;
  const t = data.totals;
  if (!t.lines.length) return <div className="container-x py-10"><Empty title="Je winkelmandje is leeg" text="Tijd om het te vullen! Bekijk de aanbiedingen of populaire producten." action={<Link to="/winkel" className="btn-primary">Naar de winkel</Link>} /></div>;

  const zone = loc?.deliverable ? loc.zone : null;
  const minOrder = zone?.min_order_cents ?? t.minOrderCents;
  const belowMin = t.itemsTotalCents < minOrder;
  const shownTotals = zone ? { ...t, deliveryFeeCents: t.deliveryFeeCents === 0 ? 0 : zone.fee_cents, totalCents: t.totalCents - t.deliveryFeeCents + (t.deliveryFeeCents === 0 ? 0 : zone.fee_cents) } : t;
  const closed = cfg && !cfg.opening.open;

  return (
    <div className="container-x py-6">
      <div className="flex items-end justify-between mb-5">
        <h1 className="text-3xl sm:text-4xl font-extrabold">Winkelmandje</h1>
        <button className="text-sm font-semibold text-grijs hover:text-rood" onClick={async () => { if (confirm('Weet je zeker dat je je mandje wilt leegmaken?')) { qc.setQueryData(['cart'], await api.del('/cart')); } }}>Mandje leegmaken</button>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="space-y-4">
          <FreeDeliveryBar t={t} />
          <ul className="card divide-y divide-lijn">
            {t.lines.map((l) => (
              <li key={l.productId} className="flex gap-3 p-3 sm:p-4">
                <Link to={`/product/${l.slug}`} className="shrink-0"><ProductImage src={l.imageUrl} className="size-20 rounded-xl" /></Link>
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between gap-3">
                    <Link to={`/product/${l.slug}`} className="font-semibold leading-snug hover:underline">{l.name}</Link>
                    <span className="font-bold tabular-nums">{euro(l.lineTotalCents)}</span>
                  </div>
                  <p className="text-xs text-grijs mt-0.5">
                    {l.unitLabel} · {euro(l.unitPriceCents)} p.st.{l.unitPriceCents < l.originalPriceCents && <span className="line-through ml-1">{euro(l.originalPriceCents)}</span>}
                    {l.depositCents > 0 && ` · + ${euro(l.depositCents)} statiegeld`}
                  </p>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {l.ageRestricted && <span className="badge bg-tegel">18+</span>}
                    {cfg?.loyalty.enabled && l.pointsEach > 0 && <span className="badge bg-gloed-soft text-gloed-inkt">+{l.pointsEach * l.qty} punten</span>}
                  </div>
                  {l.issue && <p className="mt-1 text-sm font-semibold text-rood">{l.issue}</p>}
                  <div className="mt-2 flex items-center gap-3">
                    <div className="inline-flex h-9 items-center rounded-full border border-lijn bg-kaart">
                      <button className="grid size-9 place-items-center rounded-full hover:bg-tegel" aria-label={`Eén ${l.name} minder`} onClick={() => setQty.mutate({ productId: l.productId, qty: l.qty - 1 })}><Icon.Minus size={16} /></button>
                      <span className="w-7 text-center font-bold tabular-nums">{l.qty}</span>
                      <button className="grid size-9 place-items-center rounded-full hover:bg-tegel disabled:opacity-40" aria-label={`Eén ${l.name} meer`} disabled={l.maxQty != null && l.qty >= l.maxQty} onClick={() => setQty.mutate({ productId: l.productId, qty: l.qty + 1 })}><Icon.Plus size={16} /></button>
                    </div>
                    <button className="text-sm text-grijs hover:text-rood inline-flex items-center gap-1" onClick={() => setQty.mutate({ productId: l.productId, qty: 0 })}><Icon.Trash size={15} /> Verwijder</button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          <Link to="/winkel" className="inline-flex items-center gap-1 text-sm font-semibold text-vuur"><Icon.Back size={16} /> Verder winkelen</Link>
        </div>
        <aside className="space-y-4 lg:sticky lg:top-36 h-fit">
          <CodeAndReward data={data} />
          <div className="card p-5">
            <TotalsTable t={shownTotals} feeKnown={!!zone} />
            {belowMin && <p className="mt-4 rounded-xl bg-vuur-soft px-3 py-2 text-sm font-medium">Het minimale bestelbedrag {zone ? 'op jouw adres ' : ''}is {euro(minOrder)}. Voeg nog {euro(minOrder - t.itemsTotalCents)} toe.</p>}
            {t.hasIssues && <p className="mt-4 rounded-xl bg-rood-soft px-3 py-2 text-sm font-medium">Sommige producten zijn niet beschikbaar. Verwijder ze om af te rekenen.</p>}
            {closed && <p className="mt-4 rounded-xl bg-tegel px-3 py-2 text-sm font-medium">We zijn nu gesloten{cfg?.opening.nextOpen ? ` — we openen ${DAYS[cfg.opening.nextOpen.day]} om ${cfg.opening.nextOpen.time}` : ''}. Je mandje blijft bewaard.</p>}
            <button className="btn-primary w-full h-13 mt-5 text-base" disabled={belowMin || t.hasIssues || !!closed} onClick={() => nav('/afrekenen')}>Afrekenen · {euro(shownTotals.totalCents)}</button>
            {!me && <p className="mt-3 text-center text-xs text-grijs">Bestellen kan als gast. <Link to="/inloggen?terug=/afrekenen" className="underline">Inloggen</Link> om punten te sparen.</p>}
          </div>
        </aside>
      </div>
    </div>
  );
}
