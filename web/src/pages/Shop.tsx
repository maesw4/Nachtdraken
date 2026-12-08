import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { api, qs } from '../lib/api';
import { useConfig, useTitle } from '../lib/store';
import type { Product } from '../lib/types';
import { ProductGrid } from '../components/ProductCard';
import { Empty, ErrorBox, Icon, PageLoader, Spinner } from '../components/ui';

const SORTS = [
  { v: 'populair', l: 'Populair' }, { v: 'prijs_op', l: 'Prijs laag–hoog' }, { v: 'prijs_af', l: 'Prijs hoog–laag' },
  { v: 'korting', l: 'Meeste korting' }, { v: 'nieuw', l: 'Nieuwste' }, { v: 'naam', l: 'Naam A–Z' },
];
const FILTERS = [
  { k: 'deals', l: 'Aanbiedingen' }, { k: 'instock', l: 'Op voorraad' }, { k: 'points', l: 'Met spaarpunten' },
  { k: 'bundles', l: 'Pakketten' }, { k: 'new', l: 'Nieuw' },
];
const PRICES = [{ l: 'Tot € 2', max: 200 }, { l: '€ 2 – € 5', min: 200, max: 500 }, { l: 'Vanaf € 5', min: 500 }];

export default function Shop({ dealsOnly = false }: { dealsOnly?: boolean }) {
  const { category } = useParams();
  const [sp, setSp] = useSearchParams();
  const { data: cfg } = useConfig();
  const cat = cfg?.categories.find((c) => c.slug === category);
  const q = sp.get('q') ?? '';
  const sort = sp.get('sort') ?? 'populair';
  const [showFilters, setShowFilters] = useState(false);
  useTitle(dealsOnly ? 'Aanbiedingen' : cat?.name ?? (q ? `Zoeken: ${q}` : 'Winkel'));

  const params = {
    category, q, sort, deals: dealsOnly || sp.get('deals') === '1' ? 1 : undefined, instock: sp.get('instock'), points: sp.get('points'),
    bundles: sp.get('bundles'), new: sp.get('new'), age: sp.get('age'), min: sp.get('min'), max: sp.get('max'),
  };
  const query = useInfiniteQuery({
    queryKey: ['products', params],
    queryFn: ({ pageParam }) => api.get<{ products: Product[]; hasMore: boolean }>(`/products${qs({ ...params, limit: 40, offset: pageParam })}`),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (last.hasMore ? all.length * 40 : undefined),
  });
  const products = query.data?.pages.flatMap((p) => p.products) ?? [];
  const toggle = (k: string, v = '1') => { const n = new URLSearchParams(sp); if (n.get(k) === v) n.delete(k); else n.set(k, v); setSp(n, { replace: true }); };
  const setPrice = (min?: number, max?: number) => {
    const n = new URLSearchParams(sp);
    const same = n.get('min') === (min?.toString() ?? null) && n.get('max') === (max?.toString() ?? null);
    n.delete('min'); n.delete('max');
    if (!same) { if (min) n.set('min', String(min)); if (max) n.set('max', String(max)); }
    setSp(n, { replace: true });
  };
  const activeCount = FILTERS.filter((f) => sp.get(f.k)).length + (sp.get('min') || sp.get('max') ? 1 : 0) + (sp.get('age') ? 1 : 0);
  useEffect(() => { setShowFilters(false); }, [category]);

  return (
    <div className="container-x py-6">
      <nav className="text-sm text-grijs mb-3" aria-label="Kruimelpad"><Link to="/" className="hover:text-inkt">Home</Link> / <Link to="/winkel" className="hover:text-inkt">Winkel</Link>{cat && <> / <span className="text-inkt">{cat.name}</span></>}</nav>
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
        <div>
          <h1 className="text-3xl sm:text-4xl font-extrabold">{dealsOnly ? 'Aanbiedingen' : q ? `Resultaten voor “${q}”` : cat?.name ?? 'Alle producten'}</h1>
          {dealsOnly && <p className="text-grijs mt-1">Tijdelijke acties en scherpe prijzen. Op = op.</p>}
          {cat?.restriction === 'alcohol' && <p className="mt-2 inline-flex items-center gap-2 rounded-full bg-gloed-soft px-3 py-1 text-sm font-medium"><Icon.Info size={16} /> Alleen voor 18+. Bij aflevering controleren we altijd je ID. <Link to="/alcohol" className="underline">Meer info</Link></p>}
        </div>
        <div className="flex items-center gap-2">
          <button className="chip md:hidden" onClick={() => setShowFilters(!showFilters)}>Filters{activeCount ? ` (${activeCount})` : ''}</button>
          <label className="sr-only" htmlFor="sort">Sorteren</label>
          <select id="sort" className="input input-sm w-auto rounded-full" value={sort} onChange={(e) => { const n = new URLSearchParams(sp); n.set('sort', e.target.value); setSp(n, { replace: true }); }}>
            {SORTS.map((s) => <option key={s.v} value={s.v}>{s.l}</option>)}
          </select>
        </div>
      </div>

      {/* Category pills */}
      {!dealsOnly && (
        <div className="-mx-4 sm:mx-0 overflow-x-auto no-scrollbar mb-3">
          <div className="flex gap-2 px-4 sm:px-0">
            <Link to={`/winkel${q ? `?q=${encodeURIComponent(q)}` : ''}`} className={`chip ${!category ? 'chip-active' : ''}`}>Alles</Link>
            {cfg?.categories.map((c) => <Link key={c.slug} to={`/winkel/${c.slug}`} className={`chip ${category === c.slug ? 'chip-active' : ''}`}>{c.name}</Link>)}
          </div>
        </div>
      )}
      <div className={`${showFilters ? 'flex' : 'hidden'} md:flex flex-wrap gap-2 mb-6`}>
        {FILTERS.filter((f) => !(dealsOnly && f.k === 'deals')).map((f) => (
          <button key={f.k} className={`chip ${sp.get(f.k) ? 'chip-active' : ''}`} aria-pressed={!!sp.get(f.k)} onClick={() => toggle(f.k)}>{f.l}</button>
        ))}
        <button className={`chip ${sp.get('age') === '0' ? 'chip-active' : ''}`} aria-pressed={sp.get('age') === '0'} onClick={() => toggle('age', '0')}>Zonder alcohol</button>
        <span className="w-px bg-lijn mx-1" />
        {PRICES.map((p) => {
          const on = sp.get('min') === (p.min?.toString() ?? null) && sp.get('max') === (p.max?.toString() ?? null);
          return <button key={p.l} className={`chip ${on ? 'chip-active' : ''}`} aria-pressed={on} onClick={() => setPrice(p.min, p.max)}>{p.l}</button>;
        })}
        {activeCount > 0 && <button className="chip border-transparent text-vuur" onClick={() => { const n = new URLSearchParams(); if (q) n.set('q', q); setSp(n); }}>Wis filters</button>}
      </div>

      {query.isLoading ? <PageLoader /> : query.error ? <ErrorBox error={query.error} retry={() => query.refetch()} /> : products.length === 0 ? (
        <Empty title="Geen producten gevonden" text={q ? 'Probeer een ander zoekwoord of minder filters.' : 'Er zijn hier (nog) geen producten met deze filters.'} action={<Link to="/winkel" className="btn-dark">Naar alle producten</Link>} />
      ) : (
        <>
          <p className="text-sm text-grijs mb-3">{products.length}{query.hasNextPage ? '+' : ''} producten</p>
          <ProductGrid products={products} />
          {query.hasNextPage && <div className="mt-8 text-center"><button className="btn-ghost" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>{query.isFetchingNextPage ? <Spinner /> : 'Meer producten laden'}</button></div>}
        </>
      )}
    </div>
  );
}
