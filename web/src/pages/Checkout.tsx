import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { euro, formatPostcode, isPostcode } from '../lib/format';
import { useCart, useConfig, useDebounced, useLocation2, useMe, useTitle } from '../lib/store';
import type { CartResponse, Totals } from '../lib/types';
import { CodeAndReward, TotalsTable } from '../components/CartSummary';
import { Field, Icon, PageLoader, ProductImage, Spinner } from '../components/ui';
import { track } from '../lib/analytics';

const METHODS = [
  { v: 'ideal', l: 'iDEAL', d: 'Betaal direct via je eigen bank' },
  { v: 'creditcard', l: 'Creditcard', d: 'Visa, Mastercard, American Express' },
  { v: 'applepay', l: 'Apple Pay', d: 'Op iPhone, iPad of Mac met Safari' },
  { v: 'bancontact', l: 'Bancontact', d: 'Voor Belgische bankpassen' },
];

interface Preview extends CartResponse {
  address: { street: string; city: string; postcode: string; houseNumber: string; addition: string } | null;
  coverage: { deliverable: boolean; message: string; zone: { name: string; fee_cents: number; min_order_cents: number; eta_minutes: number } | null } | null;
}

export default function Checkout() {
  useTitle('Afrekenen');
  const { me } = useMe();
  const { data: cfg } = useConfig();
  const { data: cart, isLoading } = useCart();
  const { loc } = useLocation2();
  const addresses = useQuery({ queryKey: ['addresses'], queryFn: () => api.get<{ addresses: any[] }>('/account/addresses'), enabled: !!me && me.role === 'customer' });

  const [f, setF] = useState({
    name: '', email: '', phone: '', postcode: '', houseNumber: '', addition: '', instructions: '', paymentMethod: 'ideal',
    birthDate: '', marketingOptIn: false, saveAddress: true, acceptTerms: false,
  });
  const set = (k: keyof typeof f, v: any) => setF((x) => ({ ...x, [k]: v }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  // Analytics: one 'checkout started' per visit to this page with a filled cart.
  const hasItems = (cart?.totals.lines.length ?? 0) > 0;
  useEffect(() => { if (hasItems) track.checkoutStarted(); }, [hasItems]);

  // Prefill from account / saved address / checked location
  useEffect(() => {
    if (me) setF((x) => ({ ...x, name: x.name || me.name, email: x.email || me.email, phone: x.phone || me.phone, birthDate: x.birthDate || me.birthDate || '' }));
  }, [me]);
  useEffect(() => {
    const def = addresses.data?.addresses.find((a) => a.is_default) ?? addresses.data?.addresses[0];
    if (def) setF((x) => (x.postcode ? x : { ...x, postcode: formatPostcode(def.postcode), houseNumber: def.house_number, addition: def.addition, instructions: def.instructions }));
    else if (loc?.found && loc.address?.houseNumber) setF((x) => (x.postcode ? x : { ...x, postcode: formatPostcode(loc.address!.postcode), houseNumber: loc.address!.houseNumber ?? '', addition: loc.address!.addition ?? '' }));
    else if (loc?.found) setF((x) => (x.postcode ? x : { ...x, postcode: formatPostcode(loc.address!.postcode) }));
  }, [addresses.data, loc]);

  // Live address validation + delivery fee for this address
  const addrKey = useDebounced(`${f.postcode}|${f.houseNumber}|${f.addition}`, 400);
  const [pc, hn, add] = addrKey.split('|');
  const preview = useQuery({
    queryKey: ['checkout-preview', addrKey, cart?.code, cart?.rewardId, cart?.totals.itemsTotalCents],
    queryFn: () => api.post<Preview>('/checkout/preview', { postcode: pc, houseNumber: hn, addition: add }),
    enabled: isPostcode(pc ?? '') && /^\d+$/.test(hn ?? ''), retry: false,
  });

  const totals: Totals | undefined = preview.data?.coverage?.deliverable ? preview.data.totals : cart?.totals;
  const addrOk = !!preview.data?.address && !!preview.data.coverage?.deliverable;
  const ageNeeded = !!totals?.containsAgeRestricted;

  const validate = () => {
    const e: Record<string, string> = {};
    if (f.name.trim().length < 2) e.name = 'Vul je naam in.';
    if (!/^\S+@\S+\.\S+$/.test(f.email)) e.email = 'Vul een geldig e-mailadres in.';
    if (!/^(\+31|0031|0)[1-9][0-9 \-]{7,12}$/.test(f.phone.trim())) e.phone = 'Vul een geldig Nederlands telefoonnummer in.';
    if (!isPostcode(f.postcode)) e.postcode = 'Vul een geldige postcode in.';
    if (!/^\d+$/.test(f.houseNumber)) e.houseNumber = 'Vul je huisnummer in.';
    else if (preview.data && !preview.data.address) e.houseNumber = 'Dit adres kunnen we niet vinden.';
    if (ageNeeded && !f.birthDate) e.birthDate = 'Vul je geboortedatum in (verplicht bij 18+-producten).';
    if (!f.acceptTerms) e.acceptTerms = 'Ga akkoord met de algemene voorwaarden.';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  // One key per checkout visit: a double submit or a retry after a dropped connection returns the same order.
  const idempotencyKey = useMemo(() => crypto.randomUUID(), []);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setServerError(null);
    if (!validate()) { document.querySelector('[data-error="true"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    setSubmitting(true);
    try {
      const res = await api.post<{ number: string; accessToken: string; checkoutUrl: string }>('/checkout', {
        ...f, postcode: f.postcode, birthDate: ageNeeded ? f.birthDate : null, saveAddress: !!me && f.saveAddress, idempotencyKey,
      });
      window.location.href = res.checkoutUrl;
    } catch (err) {
      const ae = err as ApiError;
      setServerError(ae.message);
      if (ae.details?.field) setErrors((x) => ({ ...x, [ae.details.field]: ae.message }));
      setSubmitting(false);
    }
  }

  const minOrder = preview.data?.coverage?.zone?.min_order_cents ?? 0;
  const belowMin = !!totals && totals.itemsTotalCents < minOrder;
  const methods = useMemo(() => METHODS.filter((m) => cfg?.payments.methods.includes(m.v)), [cfg]);

  if (isLoading || !cfg) return <PageLoader />;
  if (!cart?.totals.lines.length) return <Navigate to="/mandje" replace />;
  if (!cfg.payments.provider) return <div className="container-x py-16 text-center"><h1 className="text-2xl font-bold">Online betalen is tijdelijk niet beschikbaar</h1><p className="text-grijs mt-2">Probeer het later opnieuw of neem contact met ons op.</p></div>;

  const err = (k: string) => errors[k];
  return (
    <div className="container-x py-6">
      <Link to="/mandje" className="inline-flex items-center gap-1 text-sm font-semibold text-grijs hover:text-inkt"><Icon.Back size={16} /> Terug naar mandje</Link>
      <h1 className="text-3xl sm:text-4xl font-extrabold mt-2 mb-6">Afrekenen</h1>
      {!cfg.opening.open && <p className="mb-5 rounded-2xl bg-rood-soft p-4 font-medium">We zijn op dit moment gesloten. Je kunt bestellen zodra we weer open zijn.</p>}
      <form onSubmit={submit} noValidate className="grid gap-6 lg:grid-cols-[1fr_400px]">
        <div className="space-y-6">
          {!me && (
            <div className="rounded-2xl bg-kaart border border-lijn p-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm"><strong>Bestel je als gast.</strong> Heb je een account? Log in om punten te sparen en je gegevens te gebruiken.</p>
              <Link to="/inloggen?terug=/afrekenen" className="btn-ghost btn-sm">Inloggen</Link>
            </div>
          )}

          <section className="card p-5 sm:p-6">
            <h2 className="text-xl font-bold mb-4">1. Je gegevens</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2" data-error={!!err('name')}><Field label="Naam" error={err('name')} htmlFor="name"><input id="name" className="input" autoComplete="name" value={f.name} onChange={(e) => set('name', e.target.value)} /></Field></div>
              <div data-error={!!err('email')}><Field label="E-mailadres" error={err('email')} hint="Voor je bevestiging en statusupdates" htmlFor="email"><input id="email" type="email" className="input" autoComplete="email" value={f.email} onChange={(e) => set('email', e.target.value)} /></Field></div>
              <div data-error={!!err('phone')}><Field label="Telefoonnummer" error={err('phone')} hint="Zodat de bezorger je kan bellen" htmlFor="phone"><input id="phone" type="tel" className="input" autoComplete="tel" placeholder="06 12345678" value={f.phone} onChange={(e) => set('phone', e.target.value)} /></Field></div>
            </div>
          </section>

          <section className="card p-5 sm:p-6">
            <h2 className="text-xl font-bold mb-4">2. Bezorgadres</h2>
            {addresses.data && addresses.data.addresses.length > 0 && (
              <div className="mb-4 flex flex-wrap gap-2">
                {addresses.data.addresses.map((a) => (
                  <button type="button" key={a.id} className={`chip ${f.postcode.replace(/\s/g, '') === a.postcode && f.houseNumber === a.house_number && f.addition === a.addition ? 'chip-active' : ''}`}
                    onClick={() => setF((x) => ({ ...x, postcode: formatPostcode(a.postcode), houseNumber: a.house_number, addition: a.addition, instructions: a.instructions }))}>
                    <Icon.Pin size={14} /> {a.label}: {a.street} {a.house_number}{a.addition ? '-' + a.addition : ''}
                  </button>
                ))}
              </div>
            )}
            <div className="grid grid-cols-[1.3fr_1fr_.8fr] gap-3">
              <div data-error={!!err('postcode')}><Field label="Postcode" error={err('postcode')} htmlFor="pc"><input id="pc" className="input uppercase" autoComplete="postal-code" placeholder="1012 AB" maxLength={7} value={f.postcode} onChange={(e) => set('postcode', e.target.value)} /></Field></div>
              <div data-error={!!err('houseNumber')}><Field label="Huisnummer" error={err('houseNumber')} htmlFor="hn"><input id="hn" className="input" inputMode="numeric" value={f.houseNumber} onChange={(e) => set('houseNumber', e.target.value.replace(/\D/g, ''))} /></Field></div>
              <Field label="Toevoeging" htmlFor="add"><input id="add" className="input uppercase" maxLength={10} placeholder="A, 2…" value={f.addition} onChange={(e) => set('addition', e.target.value)} /></Field>
            </div>
            <div className="mt-3 min-h-6 text-sm" aria-live="polite">
              {preview.isFetching ? <span className="inline-flex items-center gap-2 text-grijs"><Spinner className="size-4" /> Adres controleren…</span>
                : preview.error ? <span className="text-rood font-medium">{(preview.error as ApiError).message}</span>
                : preview.data && !preview.data.address ? <span className="text-rood font-medium">Dit adres kunnen we niet vinden. Controleer postcode, huisnummer en toevoeging.</span>
                : preview.data?.address && !preview.data.coverage?.deliverable ? <span className="text-rood font-medium">{preview.data.address.street} {preview.data.address.houseNumber}, {preview.data.address.city} — {preview.data.coverage?.message}</span>
                : preview.data?.address ? <span className="inline-flex items-center gap-2 font-medium text-groen"><Icon.Check size={16} /> {preview.data.address.street} {preview.data.address.houseNumber}{preview.data.address.addition ? '-' + preview.data.address.addition : ''}, {preview.data.address.city} · bezorging ±{preview.data.coverage?.zone?.eta_minutes} min</span>
                : null}
            </div>
            <div className="mt-3"><Field label="Opmerking voor de bezorger (optioneel)" htmlFor="instr"><textarea id="instr" className="input" rows={2} maxLength={500} placeholder="Bijv. bel niet aan, baby slaapt · 3e verdieping, lift rechts" value={f.instructions} onChange={(e) => set('instructions', e.target.value)} /></Field></div>
            {me && me.role === 'customer' && <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-vuur" checked={f.saveAddress} onChange={(e) => set('saveAddress', e.target.checked)} /> Bewaar dit adres in mijn account</label>}
          </section>

          {ageNeeded && (
            <section className="card p-5 sm:p-6 border-2 border-gloed" data-error={!!err('birthDate')}>
              <h2 className="text-xl font-bold mb-2">Leeftijdscontrole (18+)</h2>
              <p className="text-sm text-grijs mb-4">Je mandje bevat alcohol. We verkopen alcohol alleen aan mensen van 18 jaar en ouder. <strong className="text-inkt">De bezorger controleert bij aflevering altijd je identiteitsbewijs.</strong> Zonder geldig ID of als je jonger bent dan 18, nemen we de 18+-producten weer mee en betalen we die terug.</p>
              <div className="max-w-xs"><Field label="Geboortedatum" error={err('birthDate')} htmlFor="bd"><input id="bd" type="date" className="input" value={f.birthDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => set('birthDate', e.target.value)} /></Field></div>
            </section>
          )}

          <section className="card p-5 sm:p-6">
            <h2 className="text-xl font-bold mb-4">{ageNeeded ? '4' : '3'}. Betaalmethode</h2>
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Betaalmethode">
              {methods.map((m) => (
                <label key={m.v} className={`flex cursor-pointer items-center gap-3 rounded-xl border p-4 transition ${f.paymentMethod === m.v ? 'border-nacht bg-maan ring-2 ring-nacht/10' : 'border-lijn hover:border-inkt'}`}>
                  <input type="radio" name="pm" value={m.v} checked={f.paymentMethod === m.v} onChange={() => set('paymentMethod', m.v)} className="size-4 accent-vuur" />
                  <span><span className="block font-semibold">{m.l}</span><span className="block text-xs text-grijs">{m.d}</span></span>
                </label>
              ))}
            </div>
            {cfg.payments.provider === 'test' && <p className="mt-3 rounded-xl bg-gloed-soft px-3 py-2 text-xs font-medium">Ontwikkelomgeving: betalingen lopen via een testbetaalpagina. Er wordt geen echt geld afgeschreven.</p>}
            <p className="mt-3 text-xs text-grijs inline-flex items-center gap-1.5"><Icon.Shield size={14} /> Veilig betalen via Mollie. Wij zien of bewaren geen bank- of kaartgegevens.</p>
          </section>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-36 h-fit">
          <div className="card p-5">
            <h2 className="font-bold text-lg mb-3">Je bestelling</h2>
            <ul className="space-y-2 mb-4 max-h-56 overflow-auto pr-1">
              {cart.totals.lines.map((l) => (
                <li key={l.productId} className="flex items-center gap-3 text-sm">
                  <ProductImage src={l.imageUrl} className="size-10 shrink-0 rounded-lg" />
                  <span className="flex-1 min-w-0 truncate">{l.qty}× {l.name}</span>
                  <span className="tabular-nums">{euro(l.lineTotalCents)}</span>
                </li>
              ))}
            </ul>
            <CodeAndReward data={preview.data?.coverage?.deliverable ? preview.data : cart} compact />
            <div className="border-t border-lijn mt-4 pt-4">{totals && <TotalsTable t={totals} feeKnown={addrOk} />}</div>
            {belowMin && <p className="mt-3 rounded-xl bg-vuur-soft px-3 py-2 text-sm font-medium">Het minimale bestelbedrag op dit adres is {euro(minOrder)}. <Link to="/winkel" className="underline">Voeg producten toe</Link>.</p>}

            <div className="mt-5 space-y-3 text-sm">
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5 size-4 accent-vuur" checked={f.marketingOptIn} onChange={(e) => set('marketingOptIn', e.target.checked)} /> <span>Stuur me af en toe aanbiedingen en nieuws per e-mail. Afmelden kan altijd.</span></label>
              <label className="flex items-start gap-2" data-error={!!err('acceptTerms')}><input type="checkbox" className="mt-0.5 size-4 accent-vuur" checked={f.acceptTerms} onChange={(e) => set('acceptTerms', e.target.checked)} />
                <span>Ik ga akkoord met de <Link to="/voorwaarden" target="_blank" className="underline">algemene voorwaarden</Link> en heb het <Link to="/privacy" target="_blank" className="underline">privacybeleid</Link> gelezen.</span></label>
              {err('acceptTerms') && <p className="text-rood font-medium">{err('acceptTerms')}</p>}
            </div>
            {serverError && <p className="mt-4 rounded-xl bg-rood-soft px-3 py-2 text-sm font-medium" role="alert">{serverError}</p>}
            {/* EU/NL consumer law: the order button must make the payment obligation explicit. */}
            <button className="btn-primary w-full h-14 mt-5 text-base" disabled={submitting || !addrOk || belowMin || !cfg.opening.open || !!totals?.hasIssues}>
              {submitting ? <Spinner /> : <>Bestellen en betalen · {euro(totals?.totalCents ?? 0)}</>}
            </button>
            {!addrOk && !preview.isFetching && <p className="mt-2 text-center text-xs text-grijs">Vul een geldig bezorgadres in om te bestellen.</p>}
          </div>
        </aside>
      </form>
    </div>
  );
}
