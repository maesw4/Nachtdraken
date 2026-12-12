import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { DAYS, euro } from '../lib/format';
import { useConfig, useMe, useTitle } from '../lib/store';
import { DeliveryChecker } from '../components/DeliveryChecker';
import { DragonIcon, Field, Icon, Spinner } from '../components/ui';

function Page({ title, intro, children }: { title: string; intro?: string; children: React.ReactNode }) {
  useTitle(title);
  return (
    <div className="container-x py-8 max-w-4xl">
      <h1 className="text-3xl sm:text-5xl font-extrabold">{title}</h1>
      {intro && <p className="text-lg text-grijs mt-3 max-w-2xl">{intro}</p>}
      <div className="mt-8">{children}</div>
    </div>
  );
}

export function LoyaltyPage() {
  const { data: cfg } = useConfig();
  const { me } = useMe();
  return (
    <Page title="Spaarpunten" intro="Bij Nachtdraken spaar je bij elke bestelling punten die je inwisselt voor echte korting.">
      <div className="grid gap-4 sm:grid-cols-3">
        {[
          { t: '1. Maak een account', d: `Gratis, in een minuut.${cfg?.loyalty.welcomePoints ? ` Je krijgt meteen ${cfg.loyalty.welcomePoints} welkomstpunten.` : ''}` },
          { t: '2. Bestel en spaar', d: `Bij elk product zie je hoeveel punten je verdient. Ze worden bijgeschreven zodra ${cfg?.loyalty.awardOn === 'delivered' ? 'je bestelling is bezorgd' : 'je betaling binnen is'}.` },
          { t: '3. Wissel in', d: 'Kies bij het afrekenen een beloning. De korting gaat direct van je bestelling af.' },
        ].map((s) => <div key={s.t} className="card p-5"><h2 className="font-bold text-lg">{s.t}</h2><p className="text-grijs mt-1">{s.d}</p></div>)}
      </div>
      <h2 className="text-2xl font-extrabold mt-10 mb-4">Beloningen</h2>
      <div className="grid gap-3 grid-cols-2 sm:grid-cols-3">
        {cfg?.loyalty.rewards.map((r) => (
          <div key={r.id} className="rounded-3xl bg-gloed p-5"><p className="text-4xl font-extrabold">{euro(r.discount_cents).replace(',00', '')}</p><p className="font-semibold">korting</p><p className="mt-3 badge bg-nacht text-white">{r.points_cost} punten</p></div>
        ))}
      </div>
      <div className="mt-8 card p-5 text-sm text-grijs space-y-2">
        <h2 className="font-bold text-inkt text-base">Goed om te weten</h2>
        <p>Punten spaar je alleen met een account; als gast bestellen kan altijd, maar dan spaar je niet. Wordt een bestelling geannuleerd of terugbetaald, dan worden de punten van die bestelling ingetrokken. Ingewisselde punten van een geannuleerde of mislukte bestelling krijg je terug.</p>
        <p>Een beloning geldt op de producten in je mandje, niet op bezorgkosten of statiegeld. Per bestelling wissel je één beloning in.</p>
      </div>
      <div className="mt-8"><Link to={me ? '/account/punten' : '/registreren'} className="btn-primary">{me ? 'Bekijk mijn punten' : 'Maak gratis een account'}</Link></div>
    </Page>
  );
}

export function DeliveryPage() {
  const { data: cfg } = useConfig();
  return (
    <Page title="Bezorging" intro="We bezorgen elke avond en nacht vanuit onze winkel, met onze eigen bezorgers.">
      <div className="max-w-xl"><DeliveryChecker /></div>
      <h2 className="text-2xl font-extrabold mt-10 mb-4">Tarieven per afstand</h2>
      <div className="card overflow-hidden">
        <table className="w-full text-left text-[15px]">
          <thead className="bg-tegel text-sm"><tr><th className="p-4">Gebied</th><th className="p-4">Bezorgkosten</th><th className="p-4">Minimaal</th><th className="p-4">Bezorgtijd</th></tr></thead>
          <tbody className="divide-y divide-lijn">
            {cfg?.delivery.zones.map((z) => <tr key={z.name}><td className="p-4 font-semibold">{z.name}</td><td className="p-4">{euro(z.fee_cents)}</td><td className="p-4">{euro(z.min_order_cents)}</td><td className="p-4">±{z.eta_minutes} min</td></tr>)}
          </tbody>
        </table>
      </div>
      {cfg && cfg.delivery.freeDeliveryFromCents > 0 && <p className="mt-3 font-semibold">Gratis bezorging bij bestellingen vanaf {euro(cfg.delivery.freeDeliveryFromCents)}.</p>}
      <h2 className="text-2xl font-extrabold mt-10 mb-4">Bezorgtijden</h2>
      <ul className="card divide-y divide-lijn max-w-md">
        {cfg?.hours.days.slice(1).concat(cfg.hours.days.slice(0, 1)).map((d) => <li key={d.day} className="flex justify-between p-4"><span className="capitalize font-medium">{DAYS[d.day]}</span><span className="tabular-nums">{d.closed ? 'Gesloten' : `${d.open} – ${d.close}`}</span></li>)}
      </ul>
      <p className="mt-3 text-sm text-grijs">De laatste bestelling nemen we {cfg?.hours.lastOrderMinutesBeforeClose} minuten voor sluiting aan. De bezorgtijd is een schatting; bij drukte of slecht weer kan het iets langer duren.</p>
    </Page>
  );
}

export function HelpPage() {
  const { data: cfg } = useConfig();
  const { me } = useMe();
  const [sp] = useSearchParams();
  const faqs = useQuery({ queryKey: ['home', !!me], queryFn: () => api.get<any>('/home') });
  const [f, setF] = useState({ name: '', email: '', phone: '', orderNumber: sp.get('bestelling') ?? '', category: sp.get('bestelling') ? 'bestelling' : 'algemeen', subject: '', message: '' });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (me) setF((x) => ({ ...x, name: x.name || me.name, email: x.email || me.email, phone: x.phone || me.phone })); }, [me]);
  useEffect(() => { if (window.location.hash === '#contact') setTimeout(() => document.getElementById('contact')?.scrollIntoView({ behavior: 'smooth' }), 200); }, []);
  const [open, setOpen] = useState<number | null>(null);
  return (
    <Page title="Hulp & contact" intro="Vraag over je bestelling, bezorging of spaarpunten? We helpen je graag — ook ’s nachts.">
      <div className="grid gap-3 sm:grid-cols-3">
        {cfg?.store.phone && <a href={`tel:${cfg.store.phone.replace(/\s/g, '')}`} className="card p-5 hover:shadow-[var(--shadow-pop)]"><Icon.Phone className="text-vuur" /><p className="font-bold mt-2">Bel ons</p><p className="text-grijs">{cfg.store.phone}</p></a>}
        {cfg?.store.whatsapp && <a href={`https://wa.me/${cfg.store.whatsapp.replace(/\D/g, '')}`} target="_blank" rel="noreferrer" className="card p-5 hover:shadow-[var(--shadow-pop)]"><Icon.Chat className="text-vuur" /><p className="font-bold mt-2">WhatsApp</p><p className="text-grijs">Stuur ons een bericht</p></a>}
        <a href={`mailto:${cfg?.store.email}`} className="card p-5 hover:shadow-[var(--shadow-pop)]"><Icon.Mail className="text-vuur" /><p className="font-bold mt-2">E-mail</p><p className="text-grijs">{cfg?.store.email}</p></a>
      </div>
      <h2 className="text-2xl font-extrabold mt-10 mb-4">Veelgestelde vragen</h2>
      <div className="card divide-y divide-lijn">
        {faqs.data?.faqs.map((q: any, i: number) => (
          <div key={i}><button className="flex w-full justify-between gap-4 p-5 text-left font-semibold" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>{q.question}<Icon.ChevronDown className={`shrink-0 transition ${open === i ? 'rotate-180' : ''}`} /></button>{open === i && <p className="px-5 pb-5 -mt-2 text-grijs">{q.answer}</p>}</div>
        ))}
      </div>
      <h2 id="contact" className="text-2xl font-extrabold mt-10 mb-4 scroll-mt-40">Stuur ons een bericht</h2>
      {done ? (
        <div className="card p-6"><p className="text-lg font-bold">Bedankt! We hebben je bericht ontvangen.</p><p className="text-grijs mt-1">Je referentienummer is <strong>#{done}</strong>. Je krijgt een bevestiging per e-mail en we reageren zo snel mogelijk.</p></div>
      ) : (
        <form className="card p-5 sm:p-6 grid gap-4 sm:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(null); try { const r = await api.post<{ ticketNumber: number }>('/contact', f); setDone(r.ticketNumber); } catch (err) { setError((err as ApiError).message); } setBusy(false); }}>
          <Field label="Naam" htmlFor="cn"><input id="cn" className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="E-mailadres" htmlFor="ce"><input id="ce" type="email" className="input" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Telefoon (optioneel)" htmlFor="ct"><input id="ct" type="tel" className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Bestelnummer (optioneel)" hint="Zo kunnen we je sneller helpen" htmlFor="co"><input id="co" className="input uppercase" placeholder="ND2612-1001" value={f.orderNumber} onChange={(e) => setF({ ...f, orderNumber: e.target.value })} /></Field>
          <Field label="Onderwerp" htmlFor="cc">
            <select id="cc" className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
              <option value="bestelling">Mijn bestelling</option><option value="bezorging">Bezorging</option><option value="betaling">Betaling of terugbetaling</option>
              <option value="spaarpunten">Spaarpunten</option><option value="account">Mijn account</option><option value="algemeen">Iets anders</option>
            </select>
          </Field>
          <Field label="Titel" htmlFor="cs"><input id="cs" className="input" required value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
          <div className="sm:col-span-2"><Field label="Bericht" htmlFor="cm"><textarea id="cm" className="input" rows={5} required minLength={10} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></Field></div>
          {error && <p className="sm:col-span-2 rounded-xl bg-rood-soft px-3 py-2 text-sm font-medium" role="alert">{error}</p>}
          <div className="sm:col-span-2 flex items-center justify-between gap-3 flex-wrap">
            <p className="text-xs text-grijs">We gebruiken je gegevens alleen om je vraag te beantwoorden. Zie ons <Link to="/privacy" className="underline">privacybeleid</Link>.</p>
            <button className="btn-primary" disabled={busy}>{busy ? <Spinner /> : 'Versturen'}</button>
          </div>
        </form>
      )}
    </Page>
  );
}

export function Unsubscribe() {
  useTitle('Afmelden');
  const [sp] = useSearchParams();
  const [state, setState] = useState<'idle' | 'busy' | 'done' | string>('idle');
  return (
    <Page title="Afmelden voor e-mails">
      {state === 'done' ? <p className="card p-6 text-lg">Je bent afgemeld. Je ontvangt geen aanbiedingen of nieuws meer van ons. Berichten over je bestellingen blijf je wel ontvangen.</p> : (
        <div className="card p-6">
          <p>Wil je geen aanbiedingen en nieuws meer van Nachtdraken ontvangen?</p>
          <button className="btn-dark mt-4" disabled={state === 'busy'} onClick={async () => { setState('busy'); try { await api.post('/unsubscribe', { token: sp.get('token') }); setState('done'); } catch (e) { setState((e as ApiError).message); } }}>Ja, meld me af</button>
          {state !== 'idle' && state !== 'busy' && <p className="mt-3 text-rood font-medium">{state}</p>}
        </div>
      )}
    </Page>
  );
}

export function NotFound() {
  useTitle('Pagina niet gevonden');
  return (
    <div className="container-x py-20 text-center">
      <DragonIcon size={240} className="mx-auto text-inkt" />
      <h1 className="mt-4 text-4xl font-extrabold">Deze pagina is opgegeten</h1>
      <p className="text-grijs mt-2">De pagina die je zoekt bestaat niet (meer).</p>
      <div className="mt-6 flex justify-center gap-2"><Link to="/" className="btn-primary">Naar home</Link><Link to="/winkel" className="btn-ghost">Naar de winkel</Link></div>
    </div>
  );
}
