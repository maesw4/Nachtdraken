import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { euro } from '../lib/format';
import { useConfig, useLocation2, useMe, useTitle } from '../lib/store';
import type { Product } from '../lib/types';
import { DeliveryChecker } from '../components/DeliveryChecker';
import { ProductRail } from '../components/ProductCard';
import { OccasionTiles, PromoCarousel, type Banner, type CollectionTile } from '../components/Merch';
import { Icon, SectionTitle, Stars } from '../components/ui';

interface HomeSection { id: string; kind: string; title: string; subtitle: string; link: string | null; products: Product[] }
interface HomeData {
  banners: Banner[];
  collections?: CollectionTile[];
  sections?: HomeSection[];
  deals: Product[]; bestsellers: Product[]; bundles: Product[]; fresh: Product[]; again: Product[];
  reviews: { author: string; city: string; rating: number; body: string }[]; faqs: { question: string; answer: string }[];
  rating: { avg: number | null; n: number };
}

export default function Home() {
  useTitle('');
  const { data: cfg } = useConfig();
  const { me } = useMe();
  const { loc } = useLocation2();
  const { data } = useQuery({ queryKey: ['home', !!me], queryFn: () => api.get<HomeData>('/home') });
  const [faqOpen, setFaqOpen] = useState<number | null>(null);
  const minFee = cfg?.delivery.zones.length ? Math.min(...cfg.delivery.zones.map((z) => z.fee_cents)) : null;
  const minEta = cfg?.delivery.zones[0]?.eta_minutes;
  const sections = data?.sections ?? [];

  return (
    <div>
      {/* ───── What we are, in one look ───── */}
      <section className="container-x pt-5 sm:pt-8">
        <div className="grid gap-5 lg:grid-cols-[1fr_400px] lg:items-end">
          <div>
            <h1 className="font-display text-[29px] leading-[1.04] font-extrabold sm:text-5xl lg:text-[54px] max-w-3xl">
              {cfg?.homepage.heroTitle ?? 'Jouw favoriete snacks. Gewoon aan huis bezorgd.'}
            </h1>
            {cfg?.homepage.heroSubtitle && <p className="mt-2 max-w-2xl text-[15px] leading-snug text-grijs sm:text-lg">{cfg.homepage.heroSubtitle}</p>}
            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <Link to="/winkel" className="btn-primary h-12 px-6 text-[15px]"><Icon.Cart size={18} /> Begin met shoppen</Link>
              <span className="flex flex-wrap gap-x-4 gap-y-1 text-grijs">
                {minEta && <span className="inline-flex items-center gap-1.5"><Icon.Bolt size={15} className="text-vuur" /> ±{minEta} min</span>}
                {minFee != null && <span className="inline-flex items-center gap-1.5"><Icon.Truck size={15} className="text-vuur" /> vanaf {euro(minFee)}</span>}
                {cfg && cfg.delivery.freeDeliveryFromCents > 0 && <span className="inline-flex items-center gap-1.5"><Icon.Gift size={15} className="text-vuur" /> gratis vanaf {euro(cfg.delivery.freeDeliveryFromCents).replace(',00', '')}</span>}
              </span>
            </div>
          </div>
          {/* Delivery check, early and honest: the result comes from the real delivery zones. */}
          <div className="hidden lg:block">
            <DeliveryBlock found={!!loc?.found} stacked />
          </div>
        </div>
      </section>

      {/* ───── Campaign banners ───── */}
      {data && data.banners.length > 0 && <div className="container-x mt-5 sm:mt-7"><PromoCarousel banners={data.banners} /></div>}

      <div className="container-x mt-5 lg:hidden"><DeliveryBlock found={!!loc?.found} /></div>

      {/* ───── Categories ───── */}
      <section className="container-x mt-8" aria-labelledby="cat-kop">
        <div className="mb-3 flex items-end justify-between gap-4">
          <h2 id="cat-kop" className="text-xl sm:text-2xl font-extrabold">Alles uit de nachtwinkel</h2>
          <Link to="/winkel" className="text-sm font-semibold text-vuur hover:underline shrink-0 inline-flex items-center">Bekijk alle producten <Icon.Chevron size={16} /></Link>
        </div>
        <div className="-mx-4 sm:mx-0 overflow-x-auto no-scrollbar">
          <div className="grid grid-flow-col grid-rows-2 auto-cols-[96px] gap-2.5 px-4 sm:px-0 sm:grid-flow-row sm:grid-rows-none sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-7">
            {cfg?.categories.map((c) => (
              <Link key={c.slug} to={`/winkel/${c.slug}`} className="cat-tile group relative h-[104px] overflow-hidden rounded-2xl p-2.5 transition hover:-translate-y-0.5 sm:h-[128px] sm:p-3" style={{ ['--cat' as string]: c.color }}>
                <span className="relative z-10 block text-[13px] font-bold leading-tight sm:text-[15px]">{c.name}</span>
                {c.image_url
                  ? <img src={c.image_url} alt="" loading="lazy" decoding="async" className="cat-foto absolute -bottom-1 -right-1 size-[70%] object-contain object-bottom transition duration-300 group-hover:scale-[1.06] group-hover:-rotate-2" />
                  : <span className="absolute bottom-2.5 right-2.5 inline-flex size-7 items-center justify-center rounded-full bg-white/70 text-[#12122b] dark:bg-white/10 dark:text-white"><Icon.Chevron size={15} /></span>}
              </Link>
            ))}
            <Link to="/winkel" className="group relative grid h-[104px] place-items-center rounded-2xl border-2 border-dashed border-lijn p-2.5 text-center text-[13px] font-bold hover:border-vuur hover:text-vuur sm:h-[128px] sm:text-[15px]">
              <span><Icon.Grid size={22} className="mx-auto mb-1.5" />Alle producten</span>
            </Link>
          </div>
        </div>
      </section>

      {/* ───── Product rails and occasions, in the order set in the admin ───── */}
      <div className="container-x mt-9 space-y-9 sm:space-y-11">
        {sections.map((s) => s.kind === 'occasions'
          ? (data?.collections?.length ? (
            <section key={s.id}>
              <SectionTitle title={s.title} sub={s.subtitle || undefined} />
              <OccasionTiles items={data.collections} />
            </section>) : null)
          : (
            <section key={s.id}>
              <SectionTitle title={s.title} sub={s.subtitle || undefined} to={s.link || undefined} />
              <ProductRail products={s.products} />
            </section>
          ))}
        {/* Older database without homepage sections: fall back to the fixed rails. */}
        {data && !data.sections && <>
          {data.deals.length > 0 && <section><SectionTitle title="Aanbiedingen" to="/aanbiedingen" /><ProductRail products={data.deals} /></section>}
          {data.bestsellers.length > 0 && <section><SectionTitle title="Populair bij Nachtdraken" to="/winkel?sort=populair" /><ProductRail products={data.bestsellers} /></section>}
          {data.fresh.length > 0 && <section><SectionTitle title="Nieuw binnen" to="/winkel?new=1" /><ProductRail products={data.fresh} /></section>}
        </>}

        {/* ───── How it works (compact) ───── */}
        <section className="grid gap-3 sm:grid-cols-3">
          {[
            { i: <Icon.Pin size={20} />, t: 'Check je adres', d: 'Zie direct of we bij je bezorgen en wat het kost.' },
            { i: <Icon.Cart size={20} />, t: 'Vul je mandje', d: 'Snacks, drinken, ijs en boodschappen. Afrekenen kan als gast.' },
            { i: <Icon.Truck size={20} />, t: 'Wij bezorgen', d: `Meestal binnen ±${minEta ?? 30} minuten aan je deur.` },
          ].map((x, n) => (
            <div key={x.t} className="flex items-start gap-3 rounded-2xl bg-kaart border border-lijn p-4">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-vuur-soft text-vuur">{x.i}</span>
              <div><p className="text-[11px] font-bold text-vuur">STAP {n + 1}</p><h3 className="font-bold leading-tight">{x.t}</h3><p className="text-grijs text-sm mt-0.5">{x.d}</p></div>
            </div>
          ))}
        </section>

        {/* ───── Loyalty ───── */}
        {cfg?.loyalty.enabled && (
          <section className="light relative overflow-hidden rounded-[28px] bg-gloed p-6 sm:p-10">
            <div className="grid gap-6 lg:grid-cols-2 lg:items-center">
              <div>
                <p className="badge bg-nacht text-white">Drakenschat</p>
                <h2 className="mt-3 text-2xl sm:text-4xl font-extrabold leading-tight">Spaar bij elke bestelling. Wissel in voor korting.</h2>
                <p className="mt-2 text-[16px] max-w-lg">Bij elk product zie je hoeveel punten je verdient{cfg.loyalty.welcomePoints > 0 ? `, en je krijgt er ${cfg.loyalty.welcomePoints} cadeau bij aanmelden` : ''}.</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Link to={me ? '/account/punten' : '/registreren'} className="btn-dark">{me ? 'Bekijk mijn punten' : 'Maak gratis een account'}</Link>
                  <Link to="/spaarpunten" className="btn btn-sm h-11 bg-kaart/60 hover:bg-kaart">Hoe werkt het?</Link>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                {cfg.loyalty.rewards.map((r) => (
                  <div key={r.id} className="rounded-2xl bg-kaart p-3 sm:p-4 text-center">
                    <p className="text-2xl sm:text-3xl font-extrabold">{euro(r.discount_cents).replace(',00', '')}</p>
                    <p className="text-xs font-semibold text-grijs mt-1">korting</p>
                    <p className="mt-2.5 rounded-full bg-nacht text-white text-xs font-bold py-1">{r.points_cost} punten</p>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* ───── Reviews (only real, approved reviews) ───── */}
        {data && data.reviews.length > 0 && (
          <section>
            <div className="flex items-end justify-between mb-4"><h2 className="text-2xl sm:text-[28px] font-extrabold">Wat klanten zeggen</h2>
              {data.rating.n > 0 && <p className="text-sm text-grijs flex items-center gap-2"><Stars n={Math.round(data.rating.avg ?? 0)} /> {String(data.rating.avg).replace('.', ',')} uit {data.rating.n}</p>}
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              {data.reviews.slice(0, 3).map((r, i) => (
                <figure key={i} className="card p-5"><Stars n={r.rating} /><blockquote className="mt-3 text-[15px]">“{r.body}”</blockquote><figcaption className="mt-3 text-sm font-semibold">{r.author}{r.city ? `, ${r.city}` : ''}</figcaption></figure>
              ))}
            </div>
          </section>
        )}

        {/* ───── FAQ + contact ───── */}
        {data && data.faqs.length > 0 && (
          <section className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
            <div>
              <h2 className="text-2xl sm:text-[28px] font-extrabold mb-4">Veelgestelde vragen</h2>
              <div className="card divide-y divide-lijn">
                {data.faqs.map((f, i) => (
                  <div key={i}>
                    <button className="flex w-full items-center justify-between gap-4 p-4 sm:p-5 text-left font-semibold" aria-expanded={faqOpen === i} onClick={() => setFaqOpen(faqOpen === i ? null : i)}>
                      {f.question}<Icon.ChevronDown className={`shrink-0 transition ${faqOpen === i ? 'rotate-180' : ''}`} />
                    </button>
                    {faqOpen === i && <p className="px-4 sm:px-5 pb-5 -mt-2 text-grijs">{f.answer}</p>}
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-[28px] bg-nacht text-white p-6 sm:p-8 h-fit">
              <h2 className="text-2xl font-extrabold">Vragen? We zijn er ook ’s nachts.</h2>
              <p className="text-white/70 mt-2">Tijdens openingstijden reageren we meestal binnen een paar minuten.</p>
              <div className="mt-5 flex flex-col gap-2">
                {cfg?.store.phone && <a href={`tel:${cfg.store.phone.replace(/\s/g, '')}`} className="btn-light justify-start"><Icon.Phone size={18} /> {cfg.store.phone}</a>}
                {cfg?.store.whatsapp && <a href={`https://wa.me/${cfg.store.whatsapp.replace(/\D/g, '')}`} target="_blank" rel="noreferrer" className="btn-light justify-start"><Icon.Chat size={18} /> WhatsApp ons</a>}
                <Link to="/hulp#contact" className="btn-primary justify-start"><Icon.Mail size={18} /> Stuur een bericht</Link>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function DeliveryBlock({ found, stacked = false }: { found: boolean; stacked?: boolean }) {
  return (
    <div>
      {!found && <p className="mb-2 flex items-center gap-2 text-[15px] font-bold"><Icon.Pin size={17} className="text-vuur" /> Bezorging bij jou in de buurt?</p>}
      <DeliveryChecker buttonLabel="Controleer mijn postcode" stacked={stacked} />
    </div>
  );
}
