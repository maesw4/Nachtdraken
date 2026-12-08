import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { euro } from '../lib/format';
import { useConfig, useMe, useTitle } from '../lib/store';
import type { Product } from '../lib/types';
import { DeliveryChecker } from '../components/DeliveryChecker';
import { ProductRail } from '../components/ProductCard';
import { OpenStatus } from '../components/Layout';
import { Icon, SectionTitle, Stars } from '../components/ui';

interface HomeData {
  banners: { id: string; title: string; subtitle: string; cta_label: string; cta_href: string; image_url: string | null; theme: string }[];
  deals: Product[]; bestsellers: Product[]; featured: Product[]; fresh: Product[]; bundles: Product[]; again: Product[];
  reviews: { author: string; city: string; rating: number; body: string }[]; faqs: { question: string; answer: string }[];
  rating: { avg: number | null; n: number };
}

const THEMES: Record<string, string> = {
  nacht: 'bg-nacht text-white', vuur: 'bg-vuur text-white', gloed: 'light bg-gloed text-inkt', maan: 'bg-kaart text-inkt border border-lijn',
};

export default function Home() {
  useTitle('');
  const { data: cfg } = useConfig();
  const { me } = useMe();
  const { data } = useQuery({ queryKey: ['home', !!me], queryFn: () => api.get<HomeData>('/home') });
  const [faqOpen, setFaqOpen] = useState<number | null>(0);
  const minFee = cfg?.delivery.zones.length ? Math.min(...cfg.delivery.zones.map((z) => z.fee_cents)) : null;
  const minEta = cfg?.delivery.zones[0]?.eta_minutes;

  return (
    <div>
      {/* ───── Hero ───── */}
      <section className="relative overflow-hidden bg-nacht text-white">
        <div aria-hidden className="pointer-events-none absolute -right-40 -top-40 size-[520px] rounded-full bg-vuur/25 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute right-10 top-10 size-2 rounded-full bg-gloed shadow-[0_0_24px_6px_rgba(255,216,77,.6)]" />
        <div className="container-x relative grid gap-10 py-12 md:py-16 lg:grid-cols-[1.1fr_.9fr] lg:items-center">
          <div>
            <p className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5"><OpenStatus /></p>
            <h1 className="mt-5 text-[40px] leading-[1.02] sm:text-6xl font-extrabold">{cfg?.homepage.heroTitle ?? 'De nachtwinkel die naar jóu komt.'}</h1>
            <p className="mt-4 text-lg text-white/75 max-w-xl">{cfg?.homepage.heroSubtitle}</p>
            <div className="mt-7 max-w-xl"><DeliveryChecker dark /></div>
            <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-sm text-white/75">
              {minEta && <span className="inline-flex items-center gap-1.5"><Icon.Bolt size={16} className="text-gloed" /> Binnen ±{minEta} min</span>}
              {minFee != null && <span className="inline-flex items-center gap-1.5"><Icon.Truck size={16} className="text-gloed" /> Bezorging vanaf {euro(minFee)}</span>}
              {cfg && cfg.delivery.freeDeliveryFromCents > 0 && <span className="inline-flex items-center gap-1.5"><Icon.Gift size={16} className="text-gloed" /> Gratis vanaf {euro(cfg.delivery.freeDeliveryFromCents)}</span>}
            </div>
          </div>
          {/* Featured promotions */}
          <div className="grid gap-3">
            {data?.banners.slice(0, 3).map((b, i) => (
              <Link key={b.id} to={b.cta_href} className={`group relative overflow-hidden rounded-3xl p-6 ${THEMES[b.theme] ?? THEMES.nacht} ${b.theme === 'nacht' ? 'ring-1 ring-white/15' : ''} ${i === 0 ? 'min-h-[190px]' : ''}`}>
                {b.image_url && <img src={b.image_url} alt="" className="absolute inset-y-0 right-0 h-full w-1/2 object-cover opacity-90" />}
                <div className={`relative ${b.image_url ? 'max-w-[55%]' : ''}`}>
                  <h2 className={`font-extrabold leading-tight ${i === 0 ? 'text-2xl sm:text-3xl' : 'text-xl'}`}>{b.title}</h2>
                  {b.subtitle && <p className="mt-1.5 text-sm opacity-80">{b.subtitle}</p>}
                  {b.cta_label && <span className="mt-4 inline-flex items-center gap-1 text-sm font-bold">{b.cta_label} <Icon.Chevron size={16} className="transition group-hover:translate-x-1" /></span>}
                </div>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* ───── Categories ───── */}
      <section className="container-x mt-10">
        <div className="-mx-4 sm:mx-0 overflow-x-auto no-scrollbar">
          <div className="flex gap-3 px-4 sm:px-0 sm:grid sm:grid-cols-4 lg:grid-cols-7">
            {cfg?.categories.map((c) => (
              <Link key={c.slug} to={`/winkel/${c.slug}`} className="cat-tile group relative shrink-0 w-[118px] h-[124px] sm:w-auto sm:h-[136px] overflow-hidden rounded-2xl p-3 transition hover:-translate-y-0.5" style={{ ['--cat' as string]: c.color }}>
                <span className="relative z-10 block text-[15px] font-bold leading-tight">{c.name}</span>
                {c.image_url
                  ? <img src={c.image_url} alt="" loading="lazy" decoding="async" className="cat-foto absolute -bottom-1 -right-1 size-[74%] object-contain object-bottom transition duration-300 group-hover:scale-[1.06] group-hover:-rotate-2" />
                  : <span className="absolute bottom-3 right-3 inline-flex size-8 items-center justify-center rounded-full bg-white/70 text-[#12122b] dark:bg-white/10 dark:text-white"><Icon.Chevron size={16} /></span>}
              </Link>
            ))}
          </div>
        </div>
      </section>

      <div className="container-x space-y-14 mt-14">
        {data && data.again.length > 0 && <section><SectionTitle title="Vaak door jou besteld" sub="Snel opnieuw in je mandje" /><ProductRail products={data.again} /></section>}
        {data && data.deals.length > 0 && <section><SectionTitle title="Aanbiedingen van vandaag" to="/aanbiedingen" /><ProductRail products={data.deals} /></section>}
        {data && data.bestsellers.length > 0 && <section><SectionTitle title="Populaire producten" to="/winkel?sort=populair" /><ProductRail products={data.bestsellers} /></section>}
        {data && data.bundles.length > 0 && <section><SectionTitle title="Voordeelpakketten" sub="Slim gecombineerd, scherper geprijsd" to="/winkel/pakketten" /><ProductRail products={data.bundles} /></section>}
        {data && data.fresh.length > 0 && <section><SectionTitle title="Nieuw binnen" to="/winkel?new=1" /><ProductRail products={data.fresh} /></section>}
        {data && data.featured.length > 0 && <section><SectionTitle title="Favorieten van de nacht" /><ProductRail products={data.featured} /></section>}

        {/* ───── How it works ───── */}
        <section className="card p-6 sm:p-10">
          <h2 className="text-2xl sm:text-3xl font-extrabold">Zo werkt het</h2>
          <div className="mt-6 grid gap-6 sm:grid-cols-3">
            {[
              { i: <Icon.Pin />, t: 'Check je adres', d: 'Vul je postcode in en zie direct of we bij je bezorgen, wat het kost en hoe snel het er is.' },
              { i: <Icon.Cart />, t: 'Vul je mandje', d: 'Kies uit snacks, drinken, ijs en boodschappen. Afrekenen kan als gast, in een minuut.' },
              { i: <Icon.Truck />, t: 'Wij bezorgen', d: 'Een van onze bezorgers brengt je bestelling naar je deur. Je krijgt updates per e-mail.' },
            ].map((s, n) => (
              <div key={s.t} className="flex gap-4">
                <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-vuur-soft text-vuur">{s.i}</span>
                <div><p className="text-xs font-bold text-vuur">STAP {n + 1}</p><h3 className="font-bold text-lg">{s.t}</h3><p className="text-grijs text-[15px] mt-1">{s.d}</p></div>
              </div>
            ))}
          </div>
        </section>

        {/* ───── Loyalty ───── */}
        {cfg?.loyalty.enabled && (
          <section className="light relative overflow-hidden rounded-3xl bg-gloed p-6 sm:p-10">
            <div className="grid gap-8 lg:grid-cols-2 lg:items-center">
              <div>
                <p className="badge bg-nacht text-white">Drakenschat</p>
                <h2 className="mt-3 text-3xl sm:text-4xl font-extrabold leading-tight">Spaar bij elke bestelling. Wissel in voor korting.</h2>
                <p className="mt-3 text-[17px] max-w-lg">Bij elk product zie je hoeveel spaarpunten je verdient. Na bezorging staan ze op je account{cfg.loyalty.welcomePoints > 0 ? ` — en je krijgt er ${cfg.loyalty.welcomePoints} cadeau bij aanmelden` : ''}.</p>
                <div className="mt-5 flex flex-wrap gap-2">
                  <Link to={me ? '/account/punten' : '/registreren'} className="btn-dark">{me ? 'Bekijk mijn punten' : 'Maak gratis een account'}</Link>
                  <Link to="/spaarpunten" className="btn btn-sm h-11 bg-kaart/60 hover:bg-kaart">Hoe werkt het?</Link>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                {cfg.loyalty.rewards.map((r) => (
                  <div key={r.id} className="rounded-2xl bg-kaart p-4 text-center">
                    <p className="text-2xl sm:text-3xl font-extrabold">{euro(r.discount_cents).replace(',00', '')}</p>
                    <p className="text-xs font-semibold text-grijs mt-1">korting</p>
                    <p className="mt-3 rounded-full bg-nacht text-white text-xs font-bold py-1">{r.points_cost} punten</p>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* ───── Why us ───── */}
        <section>
          <h2 className="text-2xl sm:text-3xl font-extrabold mb-5">Waarom Nachtdraken?</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { i: <Icon.Clock />, t: 'Open als de rest dicht is', d: 'Elke avond vanaf 18:00 tot diep in de nacht.' },
              { i: <Icon.Bolt />, t: 'Snel aan de deur', d: `Gemiddeld binnen ${minEta ?? 30} minuten bezorgd in de buurt.` },
              { i: <Icon.Shield />, t: 'Eerlijke prijzen', d: 'Bezorgkosten, statiegeld en minimumbedrag zie je vóór het afrekenen.' },
              { i: <Icon.Gift />, t: 'Sparen loont', d: 'Punten op elk product, in te wisselen voor echte korting.' },
            ].map((x) => (
              <div key={x.t} className="card p-5"><span className="text-vuur">{x.i}</span><h3 className="mt-3 font-bold">{x.t}</h3><p className="text-grijs text-sm mt-1">{x.d}</p></div>
            ))}
          </div>
        </section>

        {/* ───── Reviews (only real, approved reviews) ───── */}
        {data && data.reviews.length > 0 && (
          <section>
            <div className="flex items-end justify-between mb-5"><h2 className="text-2xl sm:text-3xl font-extrabold">Wat klanten zeggen</h2>
              {data.rating.n > 0 && <p className="text-sm text-grijs flex items-center gap-2"><Stars n={Math.round(data.rating.avg ?? 0)} /> {String(data.rating.avg).replace('.', ',')} uit {data.rating.n} beoordelingen</p>}
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              {data.reviews.slice(0, 3).map((r, i) => (
                <figure key={i} className="card p-5"><Stars n={r.rating} /><blockquote className="mt-3 text-[15px]">“{r.body}”</blockquote><figcaption className="mt-3 text-sm font-semibold">{r.author}{r.city ? `, ${r.city}` : ''}</figcaption></figure>
              ))}
            </div>
          </section>
        )}

        {/* ───── FAQ + contact ───── */}
        <section className="grid gap-8 lg:grid-cols-[1.4fr_1fr]">
          <div>
            <h2 className="text-2xl sm:text-3xl font-extrabold mb-5">Veelgestelde vragen</h2>
            <div className="card divide-y divide-lijn">
              {data?.faqs.map((f, i) => (
                <div key={i}>
                  <button className="flex w-full items-center justify-between gap-4 p-5 text-left font-semibold" aria-expanded={faqOpen === i} onClick={() => setFaqOpen(faqOpen === i ? null : i)}>
                    {f.question}<Icon.ChevronDown className={`shrink-0 transition ${faqOpen === i ? 'rotate-180' : ''}`} />
                  </button>
                  {faqOpen === i && <p className="px-5 pb-5 -mt-2 text-grijs">{f.answer}</p>}
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-3xl bg-nacht text-white p-6 sm:p-8 h-fit">
            <h2 className="text-2xl font-extrabold">Vragen? We zijn er ook ’s nachts.</h2>
            <p className="text-white/70 mt-2">Tijdens openingstijden reageren we meestal binnen een paar minuten.</p>
            <div className="mt-5 flex flex-col gap-2">
              {cfg?.store.phone && <a href={`tel:${cfg.store.phone.replace(/\s/g, '')}`} className="btn-light justify-start"><Icon.Phone size={18} /> {cfg.store.phone}</a>}
              {cfg?.store.whatsapp && <a href={`https://wa.me/${cfg.store.whatsapp.replace(/\D/g, '')}`} target="_blank" rel="noreferrer" className="btn-light justify-start"><Icon.Chat size={18} /> WhatsApp ons</a>}
              <Link to="/hulp#contact" className="btn-primary justify-start"><Icon.Mail size={18} /> Stuur een bericht</Link>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
