import { ThemeToggle } from '../lib/theme';
import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { DAYS, euro } from '../lib/format';
import { useCart, useConfig, useDebounced, useLocation2, useMe } from '../lib/store';
import type { Product } from '../lib/types';
import { Icon, Logo, ProductImage } from './ui';
import { AnalyticsAndConsent, openConsent } from './Consent';

export function OpenStatus({ compact = false }: { compact?: boolean }) {
  const { data } = useConfig();
  const { loc } = useLocation2();
  if (!data) return null;
  const o = data.opening;
  const eta = loc?.deliverable ? loc.zone?.eta_minutes : data.delivery.zones[0]?.eta_minutes;
  return (
    <span className={`inline-flex items-center gap-2 text-sm ${compact ? '' : 'font-medium'}`}>
      <span className={`size-2 rounded-full ${o.open ? 'bg-groen shadow-[0_0_0_4px_rgba(30,158,90,.2)]' : 'bg-rood'}`} />
      {o.open ? <>Open tot {o.closesAt}{eta ? <span className="hidden sm:inline"> · bezorging ±{eta} min</span> : null}</>
        : <>Gesloten{o.nextOpen ? ` · open ${o.nextOpen.day === new Date().getDay() ? 'vandaag' : DAYS[o.nextOpen.day]} om ${o.nextOpen.time}` : ''}</>}
    </span>
  );
}

export function SearchBox({ onDone, autoFocus = false }: { onDone?: () => void; autoFocus?: boolean }) {
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const debounced = useDebounced(term, 150);
  const nav = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const { data } = useQuery({
    queryKey: ['suggest', debounced],
    queryFn: () => api.get<{ products: Product[]; categories: { slug: string; name: string }[]; popular: boolean }>(`/search/suggest?q=${encodeURIComponent(debounced)}`),
    enabled: open, staleTime: 30_000,
  });
  useEffect(() => {
    const h = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const products = data?.products ?? [];
  const go = (path: string) => { setOpen(false); setTerm(''); onDone?.(); nav(path); };
  return (
    <div ref={box} className="relative w-full">
      <form role="search" onSubmit={(e) => { e.preventDefault(); if (active >= 0 && products[active]) go(`/product/${products[active].slug}`); else if (term.trim()) go(`/winkel?q=${encodeURIComponent(term.trim())}`); }}>
        <label className="flex items-center gap-2 rounded-full bg-kaart/95 h-11 px-4 text-inkt focus-within:ring-4 focus-within:ring-vuur/30">
          <Icon.Search size={18} className="text-grijs shrink-0" />
          <span className="sr-only">Zoeken</span>
          <input value={term} onChange={(e) => { setTerm(e.target.value); setActive(-1); setOpen(true); }} onFocus={() => setOpen(true)} autoFocus={autoFocus}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, products.length - 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, -1)); }
              if (e.key === 'Escape') setOpen(false);
            }}
            placeholder="Zoek chips, cola, ijs…" className="w-full bg-transparent outline-none text-[15px] placeholder:text-grijs/80" role="combobox" aria-expanded={open} aria-controls="zoek-suggesties" autoComplete="off" />
          {term && <button type="button" onClick={() => setTerm('')} aria-label="Zoekterm wissen" className="text-grijs"><Icon.X size={16} /></button>}
        </label>
      </form>
      {open && data && (products.length > 0 || data.categories.length > 0 || debounced) && (
        <div id="zoek-suggesties" role="listbox" className="absolute left-0 right-0 top-[calc(100%+8px)] z-50 rounded-2xl bg-kaart p-2 text-inkt shadow-[var(--shadow-pop)] animate-fade-in">
          {data.popular && <p className="px-3 pt-1 pb-2 text-xs font-semibold uppercase tracking-wide text-grijs">Populair</p>}
          {data.categories.map((c) => (
            <button key={c.slug} onClick={() => go(`/winkel/${c.slug}`)} className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-maan">
              <span className="grid size-9 place-items-center rounded-lg bg-tegel"><Icon.Search size={16} /></span>
              <span><span className="text-xs text-grijs block">Categorie</span><span className="font-semibold">{c.name}</span></span>
            </button>
          ))}
          {products.map((p, i) => (
            <button key={p.id} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => go(`/product/${p.slug}`)}
              className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left ${i === active ? 'bg-maan' : 'hover:bg-maan'}`}>
              <ProductImage src={p.imageUrl} className="size-10 shrink-0 rounded-lg" />
              <span className="flex-1 min-w-0"><span className="block truncate font-medium">{p.name}</span><span className="text-xs text-grijs">{p.unitLabel}</span></span>
              <span className={`font-bold tabular-nums ${p.promo ? 'text-vuur' : ''}`}>{euro(p.effectivePriceCents)}</span>
            </button>
          ))}
          {!data.popular && products.length === 0 && data.categories.length === 0 && <p className="px-3 py-4 text-sm text-grijs">Niets gevonden voor “{debounced}”. Probeer een ander woord.</p>}
          {!data.popular && products.length > 0 && <button onClick={() => go(`/winkel?q=${encodeURIComponent(term)}`)} className="w-full rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-vuur hover:bg-maan">Alle resultaten voor “{term}”</button>}
        </div>
      )}
    </div>
  );
}

function CartButton() {
  const { data } = useCart();
  const count = data?.totals.lines.reduce((a, l) => a + l.qty, 0) ?? 0;
  const [bump, setBump] = useState(false);
  const prev = useRef(count);
  useEffect(() => { if (count > prev.current) { setBump(true); setTimeout(() => setBump(false), 400); } prev.current = count; }, [count]);
  return (
    <Link to="/mandje" className="relative inline-flex h-11 items-center gap-2 rounded-full bg-vuur px-4 font-semibold text-white hover:bg-vuur-dark" aria-label={`Winkelmandje, ${count} producten`}>
      <Icon.Cart size={20} />
      <span className="hidden sm:inline md:hidden lg:inline tabular-nums">{count > 0 ? euro(data!.totals.itemsTotalCents) : 'Mandje'}</span>
      {count > 0 && <span className={`absolute -right-1 -top-1 grid min-w-5 h-5 place-items-center rounded-full bg-gloed px-1 text-xs font-bold text-nacht ${bump ? 'animate-bump' : ''}`}>{count}</span>}
    </Link>
  );
}

function Header() {
  const { me } = useMe();
  const { data: cfg } = useConfig();
  const [menu, setMenu] = useState(false);
  const loc = useLocation();
  useEffect(() => setMenu(false), [loc.pathname]);
  const links = [
    { to: '/winkel', label: 'Winkel' }, { to: '/aanbiedingen', label: 'Aanbiedingen' },
    ...(cfg?.loyalty.enabled ? [{ to: '/spaarpunten', label: 'Spaarpunten' }] : []), { to: '/hulp', label: 'Hulp' },
  ];
  return (
    <header className="sticky top-0 z-40 bg-nacht text-white">
      {cfg?.homepage.announcement && <div className="bg-gloed text-nacht text-center text-sm font-semibold py-1.5 px-4">{cfg.homepage.announcement}</div>}
      <div className="container-x flex h-16 items-center gap-3 md:gap-4 lg:gap-6">
        <button className="md:hidden -ml-2 grid size-10 place-items-center rounded-full hover:bg-white/10" onClick={() => setMenu(!menu)} aria-label="Menu" aria-expanded={menu}><Icon.Menu /></button>
        <Link to="/" aria-label="Nachtdraken home" className="shrink-0"><Logo light small /></Link>
        <nav className="hidden md:flex items-center gap-1" aria-label="Hoofdmenu">
          {links.map((l) => <NavLink key={l.to} to={l.to} className={({ isActive }) => `rounded-full px-2 lg:px-3 py-2 text-[15px] font-medium whitespace-nowrap ${isActive ? 'bg-white/15' : 'text-white/80 hover:text-white'}`}>{l.label}</NavLink>)}
        </nav>
        <div className="hidden lg:block flex-1 max-w-md ml-auto"><SearchBox /></div>
        <div className="ml-auto lg:ml-0 flex shrink-0 items-center gap-1 sm:gap-2">
          <Link to={me ? (me.role === 'customer' ? '/account' : '/beheer') : '/inloggen'} className="inline-flex h-11 items-center gap-2 rounded-full px-3 hover:bg-white/10" aria-label={me ? 'Mijn account' : 'Inloggen'}>
            <Icon.User size={20} />
            <span className="hidden sm:inline md:hidden lg:inline text-[15px] font-medium">{me ? (me.role === 'customer' ? me.name.split(' ')[0] : 'Beheerpaneel') : 'Inloggen'}</span>
            {me && me.role === 'customer' && cfg?.loyalty.enabled && <span className="hidden sm:inline md:hidden lg:inline badge bg-gloed text-nacht">{me.pointsBalance} pt</span>}
          </Link>
          <ThemeToggle className="hidden md:inline-flex" />
          <CartButton />
        </div>
      </div>
      <div className="lg:hidden container-x pb-3"><SearchBox /></div>
      <div className="border-t border-white/10">
        <div className="container-x flex h-9 items-center justify-between gap-3 text-white/80 whitespace-nowrap overflow-hidden"><div className="min-w-0 truncate"><OpenStatus compact /></div><Link to="/bezorging" className="text-sm hover:text-white shrink-0"><span className="sm:hidden">Bezorging</span><span className="hidden sm:inline">Bezorggebied & tarieven</span></Link></div>
      </div>
      {menu && (
        <nav className="md:hidden border-t border-white/10 bg-nacht-2 animate-fade-in" aria-label="Mobiel menu">
          <div className="container-x py-2 flex flex-col">
            {[{ to: '/', label: 'Home' }, ...links, { to: me ? '/account' : '/inloggen', label: me ? 'Mijn account' : 'Inloggen / registreren' }].map((l) => (
              <Link key={l.to} to={l.to} className="py-3 text-lg font-semibold border-b border-white/5">{l.label}</Link>
            ))}
            <div className="flex items-center justify-between py-3"><span className="text-lg font-semibold">Weergave</span><ThemeToggle withLabel className="bg-white/10" /></div>
          </div>
        </nav>
      )}
    </header>
  );
}

const hideBottomNav = (path: string) => path === '/afrekenen' || path.startsWith('/bestelling');

function StickyCartBar() {
  const { data } = useCart();
  const loc = useLocation();
  const count = data?.totals.lines.reduce((a, l) => a + l.qty, 0) ?? 0;
  if (!count || ['/mandje', '/afrekenen'].includes(loc.pathname) || loc.pathname.startsWith('/bestelling')) return null;
  const t = data!.totals;
  return (
    <div className="md:hidden fixed inset-x-0 bottom-[calc(64px+env(safe-area-inset-bottom))] z-40 px-3 pb-2">
      <Link to="/mandje" className="flex h-12 items-center justify-between rounded-full bg-vuur px-4 text-white font-semibold shadow-[var(--shadow-pop)]">
        <span className="inline-flex items-center gap-2"><span className="grid size-7 place-items-center rounded-full bg-white/20 text-sm">{count}</span> Bekijk mandje</span>
        <span className="tabular-nums">{euro(t.itemsTotalCents)}</span>
      </Link>
    </div>
  );
}

/** App-style tab bar on phones. */
function BottomNav() {
  const { data } = useCart();
  const { me } = useMe();
  const loc = useLocation();
  if (hideBottomNav(loc.pathname)) return null;
  const count = data?.totals.lines.reduce((a, l) => a + l.qty, 0) ?? 0;
  const tabs = [
    { to: '/', l: 'Ontdek', i: <Icon.Home size={22} />, end: true },
    { to: '/aanbiedingen', l: 'Aanbiedingen', i: <Icon.Tag size={22} /> },
    { to: '/zoeken', l: 'Zoeken', i: <Icon.Search size={22} /> },
    { to: '/mandje', l: 'Mandje', i: <Icon.Cart size={22} />, n: count },
    { to: me ? (me.role === 'customer' ? '/account' : '/beheer') : '/inloggen', l: me ? 'Account' : 'Inloggen', i: <Icon.User size={22} /> },
  ];
  return (
    <nav aria-label="Snelmenu" className="md:hidden fixed inset-x-0 bottom-0 z-40 border-t border-lijn bg-kaart/95 backdrop-blur pb-[env(safe-area-inset-bottom)]">
      <div className="grid h-16 grid-cols-5">
        {tabs.map((t) => (
          <NavLink key={t.l} to={t.to} end={t.end} className={({ isActive }) => `relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold ${isActive ? 'text-vuur' : 'text-grijs'}`}>
            <span className="relative">{t.i}{!!t.n && <span className="absolute -right-2.5 -top-1.5 grid min-w-[18px] h-[18px] place-items-center rounded-full bg-vuur px-1 text-[10px] font-bold text-white">{t.n}</span>}</span>
            {t.l}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}

function Footer() {
  const { data } = useConfig();
  const s = data?.store;
  return (
    <footer className="mt-16 bg-nacht text-white/80 pb-[calc(124px+env(safe-area-inset-bottom))] md:pb-0">
      <div className="container-x grid gap-10 py-14 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <Logo light />
          <p className="mt-3 text-sm max-w-xs">{s?.tagline ?? 'Open als de rest dicht is'}. Snacks, drinken en boodschappen tot diep in de nacht aan je deur.</p>
          {s && <address className="not-italic mt-4 text-sm space-y-1">
            <div>{s.street}, {s.postcode} {s.city}</div>
            <a href={`tel:${s.phone.replace(/\s/g, '')}`} className="block hover:text-white">{s.phone}</a>
            <a href={`mailto:${s.email}`} className="block hover:text-white">{s.email}</a>
          </address>}
        </div>
        <div>
          <h3 className="text-white font-bold mb-3">Winkel</h3>
          <ul className="space-y-2 text-sm">
            <li><Link to="/winkel" className="hover:text-white">Alle producten</Link></li>
            <li><Link to="/aanbiedingen" className="hover:text-white">Aanbiedingen</Link></li>
            {data?.categories.slice(0, 5).map((c) => <li key={c.slug}><Link to={`/winkel/${c.slug}`} className="hover:text-white">{c.name}</Link></li>)}
          </ul>
        </div>
        <div>
          <h3 className="text-white font-bold mb-3">Hulp & info</h3>
          <ul className="space-y-2 text-sm">
            <li><Link to="/hulp" className="hover:text-white">Klantenservice & FAQ</Link></li>
            <li><Link to="/bezorging" className="hover:text-white">Bezorging</Link></li>
            <li><Link to="/spaarpunten" className="hover:text-white">Spaarpunten</Link></li>
            <li><Link to="/account/bestellingen" className="hover:text-white">Volg je bestelling</Link></li>
            <li><Link to="/alcohol" className="hover:text-white">Alcohol & leeftijdscontrole</Link></li>
          </ul>
        </div>
        <div>
          <h3 className="text-white font-bold mb-3">Openingstijden</h3>
          <ul className="space-y-1 text-sm tabular-nums">
            {data?.hours.days.slice(1).concat(data.hours.days.slice(0, 1)).map((d) => (
              <li key={d.day} className="flex justify-between gap-4"><span className="capitalize">{DAYS[d.day]}</span><span>{d.closed ? 'Gesloten' : `${d.open} – ${d.close}`}</span></li>
            ))}
          </ul>
        </div>
      </div>
      <div className="border-t border-white/10">
        <div className="container-x flex flex-col sm:flex-row gap-3 justify-between py-5 text-xs">
          <span>© {new Date().getFullYear()} {s?.name ?? 'Nachtdraken'}{s?.kvk ? ` · KvK ${s.kvk}` : ''}{s?.btw ? ` · btw ${s.btw}` : ''} · Alle prijzen incl. btw</span>
          <span className="flex flex-wrap gap-4">
            <Link to="/voorwaarden" className="hover:text-white">Algemene voorwaarden</Link>
            <Link to="/privacy" className="hover:text-white">Privacy</Link>
            <Link to="/cookies" className="hover:text-white">Cookies</Link>
            <button type="button" onClick={openConsent} className="hover:text-white">Cookie-instellingen</button>
            <Link to="/beeldverantwoording" className="hover:text-white">Beeldverantwoording</Link>
          </span>
        </div>
      </div>
    </footer>
  );
}

export function SiteLayout() {
  const loc = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [loc.pathname]);
  return (
    <div className="min-h-dvh flex flex-col">
      <a href="#inhoud" className="sr-only focus:not-sr-only focus:fixed focus:z-50 focus:m-2 focus:rounded focus:bg-kaart focus:p-2">Naar inhoud</a>
      <Header />
      <main id="inhoud" className="flex-1">
        <Outlet />
      </main>
      <Footer />
      <StickyCartBar />
      <BottomNav />
      <AnalyticsAndConsent />
    </div>
  );
}
