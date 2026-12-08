import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api } from '../lib/api';
import { dateTime, euro, formatPostcode, time } from '../lib/format';
import { useConfig, useMe, useTitle } from '../lib/store';
import { ErrorBox, Icon, PageLoader } from '../components/ui';

const STEPS = [
  { s: 'new', l: 'Ontvangen' }, { s: 'preparing', l: 'Wordt klaargemaakt' }, { s: 'ready', l: 'Klaar' },
  { s: 'out_for_delivery', l: 'Onderweg' }, { s: 'delivered', l: 'Bezorgd' },
];

export default function OrderStatus() {
  const { number } = useParams();
  const [sp] = useSearchParams();
  const token = sp.get('t');
  const justPaid = sp.get('betaald');
  const { me } = useMe();
  const { data: cfg } = useConfig();
  const qc = useQueryClient();
  const { data: o, isLoading, error, refetch } = useQuery({
    queryKey: ['order', number, token],
    queryFn: () => api.get<any>(`/orders/${number}?${new URLSearchParams({ ...(token ? { t: token } : {}), ...(justPaid ? { betaald: '1' } : {}) })}`),
    // Poll while the order is moving so status changes appear without reloading.
    refetchInterval: (q) => (q.state.data && ['delivered', 'cancelled', 'payment_failed'].includes(q.state.data.status) ? false : 15_000),
  });
  useTitle(`Bestelling ${number}`);
  useEffect(() => { if (o?.paymentStatus === 'paid') { qc.invalidateQueries({ queryKey: ['cart'] }); qc.invalidateQueries({ queryKey: ['me'] }); } }, [o?.paymentStatus, qc]);

  if (isLoading) return <PageLoader />;
  if (error || !o) return <div className="container-x py-10"><ErrorBox error={error} /><p className="text-center text-sm text-grijs">Gebruik de link uit je bevestigingsmail, of <Link to="/inloggen" className="underline">log in</Link>.</p></div>;

  const stepIdx = STEPS.findIndex((s) => s.s === o.status);
  const failed = o.status === 'payment_failed';
  const cancelled = o.status === 'cancelled';
  const awaiting = o.status === 'awaiting_payment';

  return (
    <div className="container-x py-8 max-w-3xl">
      {failed ? (
        <div className="card p-6 sm:p-8 text-center">
          <div className="mx-auto grid size-16 place-items-center rounded-full bg-rood-soft text-rood"><Icon.X size={30} /></div>
          <h1 className="mt-4 text-3xl font-extrabold">Betaling niet gelukt</h1>
          <p className="text-grijs mt-2">Je bestelling {o.number} is niet betaald en daarom niet geplaatst. Er is niets afgeschreven. Je mandje staat nog voor je klaar.</p>
          <Link to="/mandje" className="btn-primary mt-6">Terug naar mandje</Link>
        </div>
      ) : awaiting ? (
        <div className="card p-6 sm:p-8 text-center">
          <div className="mx-auto grid size-16 place-items-center rounded-full bg-gloed-soft"><Icon.Clock size={30} /></div>
          <h1 className="mt-4 text-3xl font-extrabold">We wachten op je betaling</h1>
          <p className="text-grijs mt-2">Zodra je betaling binnen is, gaan we aan de slag. Deze pagina werkt zichzelf bij.</p>
          {o.payUrl && <a href={o.payUrl} className="btn-primary mt-6">Betaling afronden</a>}
        </div>
      ) : (
        <div className={`rounded-3xl p-6 sm:p-8 ${cancelled ? 'bg-tegel' : 'bg-nacht text-white'}`}>
          <p className={`text-sm ${cancelled ? 'text-grijs' : 'text-white/70'}`}>Bestelling {o.number}</p>
          <h1 className="mt-1 text-3xl sm:text-4xl font-extrabold">
            {cancelled ? 'Bestelling geannuleerd' : o.status === 'delivered' ? 'Bezorgd! Eet smakelijk 🐉' : justPaid && o.status === 'new' ? `Bedankt, ${o.contactName.split(' ')[0]}! Je bestelling is binnen.` : o.statusLabel}
          </h1>
          {!cancelled && o.status !== 'delivered' && o.estimatedDeliveryAt && <p className="mt-2 text-lg text-white/80">Verwachte bezorging rond <strong className="text-gloed">{time(o.estimatedDeliveryAt)}</strong></p>}
          {cancelled && o.cancelReason && <p className="mt-2 text-grijs">Reden: {o.cancelReason}. {o.paymentStatus === 'refunded' ? 'Het betaalde bedrag storten we terug (1–3 werkdagen).' : ''}</p>}
          {!cancelled && (
            <ol className="mt-8 grid grid-cols-5 gap-1" aria-label="Status van je bestelling">
              {STEPS.map((s, i) => (
                <li key={s.s} className="text-center">
                  <div className={`h-1.5 rounded-full ${i <= stepIdx ? 'bg-vuur' : 'bg-white/20'}`} />
                  <p className={`mt-2 text-[11px] sm:text-xs ${i <= stepIdx ? 'text-white font-semibold' : 'text-white/50'}`} aria-current={i === stepIdx ? 'step' : undefined}>{s.l}</p>
                </li>
              ))}
            </ol>
          )}
          {!cancelled && o.status !== 'delivered' && <p className="mt-6 text-sm text-white/60">We sturen je een e-mail zodra je bestelling onderweg is. Live volgen van de bezorger is nog niet beschikbaar.</p>}
        </div>
      )}

      {o.containsAgeRestricted && !cancelled && !failed && (
        <p className="mt-4 flex gap-3 rounded-2xl border-2 border-gloed bg-kaart p-4 text-sm"><Icon.Shield className="shrink-0" /> <span><strong>Houd je ID bij de hand.</strong> Je bestelling bevat 18+-producten; de bezorger controleert je identiteitsbewijs.</span></p>
      )}

      {o.isGuest && o.paymentStatus === 'paid' && cfg?.loyalty.enabled && !me && (
        <div className="mt-4 rounded-2xl bg-gloed p-5 flex flex-wrap items-center justify-between gap-3">
          <p className="font-semibold">Had je een account gehad, dan spaarde je nu {o.pointsToEarn} punten. Volgende keer wel?</p>
          <Link to={`/registreren?email=${encodeURIComponent(o.contactEmail)}`} className="btn-dark btn-sm">Account aanmaken</Link>
        </div>
      )}
      {!o.isGuest && o.pointsToEarn > 0 && o.paymentStatus === 'paid' && o.status !== 'delivered' && cfg?.loyalty.enabled && (
        <p className="mt-4 rounded-2xl bg-gloed-soft p-4 text-sm font-medium">🐉 Je verdient <strong>{o.pointsToEarn} punten</strong> met deze bestelling. Ze worden bijgeschreven zodra hij is bezorgd.</p>
      )}

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <div className="card p-5">
          <h2 className="font-bold mb-2">Bezorgadres</h2>
          <p className="text-[15px]">{o.contactName}<br />{o.address.street} {o.address.houseNumber}{o.address.addition ? '-' + o.address.addition : ''}<br />{formatPostcode(o.address.postcode)} {o.address.city}</p>
          {o.instructions && <p className="mt-2 text-sm text-grijs">“{o.instructions}”</p>}
        </div>
        <div className="card p-5">
          <h2 className="font-bold mb-2">Hulp nodig?</h2>
          <p className="text-sm text-grijs">Besteld op {dateTime(o.createdAt)}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <a href={`tel:${o.storePhone.replace(/\s/g, '')}`} className="btn-ghost btn-sm"><Icon.Phone size={16} /> Bel ons</a>
            <Link to={`/hulp?bestelling=${o.number}#contact`} className="btn-ghost btn-sm"><Icon.Mail size={16} /> Stuur bericht</Link>
          </div>
        </div>
      </div>

      <div className="card p-5 mt-4">
        <h2 className="font-bold mb-3">Overzicht</h2>
        <ul className="divide-y divide-lijn text-[15px]">
          {o.items.map((i: any, n: number) => (
            <li key={n} className="flex justify-between gap-3 py-2"><span>{i.qty}× {i.name} <span className="text-grijs text-sm">{i.unit_label}</span></span><span className="tabular-nums">{euro(i.line_total_cents)}</span></li>
          ))}
        </ul>
        <dl className="mt-3 space-y-1 text-sm border-t border-lijn pt-3">
          {o.totals.depositTotalCents > 0 && <div className="flex justify-between"><dt>Statiegeld</dt><dd>{euro(o.totals.depositTotalCents)}</dd></div>}
          {o.totals.codeDiscountCents > 0 && <div className="flex justify-between text-groen"><dt>Kortingscode</dt><dd>− {euro(o.totals.codeDiscountCents)}</dd></div>}
          {o.totals.rewardDiscountCents > 0 && <div className="flex justify-between text-groen"><dt>Spaarpunten ({o.pointsRedeemed} pt)</dt><dd>− {euro(o.totals.rewardDiscountCents)}</dd></div>}
          <div className="flex justify-between"><dt>Bezorgkosten</dt><dd>{o.totals.deliveryFeeCents ? euro(o.totals.deliveryFeeCents) : 'Gratis'}</dd></div>
          <div className="flex justify-between text-base font-extrabold pt-2"><dt>Totaal</dt><dd>{euro(o.totals.totalCents)}</dd></div>
        </dl>
      </div>
      <button onClick={() => refetch()} className="mt-4 text-sm text-grijs hover:text-inkt inline-flex items-center gap-1"><Icon.Repeat size={14} /> Status vernieuwen</button>
    </div>
  );
}
