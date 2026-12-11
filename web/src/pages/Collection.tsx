import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { euro } from '../lib/format';
import { useCart, useTitle, useToast } from '../lib/store';
import type { Product } from '../lib/types';
import { ProductGrid } from '../components/ProductCard';
import { Collage, OccasionTiles, type CollectionTile } from '../components/Merch';
import { Icon, PageLoader, Spinner } from '../components/ui';

type CollectionData = CollectionTile & { products: Product[] };

export default function Collection() {
  const { slug = '' } = useParams();
  const { data: k, isLoading, error } = useQuery({ queryKey: ['collection', slug], queryFn: () => api.get<CollectionData>(`/collections/${encodeURIComponent(slug)}`), retry: false });
  const home = useQuery({ queryKey: ['home', 'collections'], queryFn: () => api.get<{ collections?: CollectionTile[] }>('/home'), staleTime: 60_000 });
  const { data: cart } = useCart();
  const qc = useQueryClient();
  const toast = useToast();
  useTitle(k?.title ?? 'Collectie');

  const inCart = new Set(cart?.totals.lines.map((l) => l.productId));
  // Bundles are left out: they contain the same products as the loose items in the collection.
  const missing = (k?.products ?? []).filter((p) => p.available && !p.isBundle && !inCart.has(p.id));
  const missingTotal = missing.reduce((a, p) => a + p.effectivePriceCents, 0);

  // Adds one of each product that isn't in the cart yet. The server re-checks stock and prices.
  const addAll = useMutation({
    mutationFn: async () => {
      let last: unknown = null; let added = 0;
      for (const p of missing) {
        try { last = await api.post('/cart/items', { productId: p.id, qty: 1, mode: 'set' }); added++; }
        catch (e) { toast.show(`${p.name}: ${(e as ApiError).message}`, 'error'); }
      }
      return { last, added };
    },
    onSuccess: ({ last, added }) => {
      if (last) qc.setQueryData(['cart'], last);
      qc.invalidateQueries({ queryKey: ['cart'] });
      if (added) toast.show(`${added} ${added === 1 ? 'product' : 'producten'} toegevoegd aan je mandje`);
    },
  });

  if (isLoading) return <PageLoader />;
  if (error || !k) return (
    <div className="container-x py-16 text-center">
      <h1 className="text-2xl font-extrabold">Deze collectie bestaat niet (meer)</h1>
      <Link to="/winkel" className="btn-primary mt-5">Bekijk alle producten</Link>
    </div>
  );
  const others = (home.data?.collections ?? []).filter((c) => c.slug !== k.slug);

  return (
    <div className="container-x pt-5 sm:pt-8">
      <nav className="text-sm text-grijs mb-3" aria-label="Kruimelpad"><Link to="/" className="hover:text-inkt">Home</Link> / <span className="text-inkt">{k.title}</span></nav>
      <header className="cat-tile relative overflow-hidden rounded-[28px] p-5 sm:p-8" style={{ ['--cat' as string]: k.color }}>
        <div className="grid items-center gap-5 sm:grid-cols-[1fr_260px]">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider opacity-70">Collectie</p>
            <h1 className="font-display text-[34px] leading-none font-extrabold sm:text-5xl">{k.title}</h1>
            {k.subtitle && <p className="mt-2 text-[15px] opacity-80 sm:text-lg">{k.subtitle}</p>}
            <div className="mt-5 flex flex-wrap items-center gap-3">
              {missing.length > 0 ? (
                <button className="btn-primary h-12 px-5" disabled={addAll.isPending} onClick={() => addAll.mutate()}>
                  {addAll.isPending ? <Spinner /> : <><Icon.Cart size={18} /> Alles in mijn mandje · {euro(missingTotal)}</>}
                </button>
              ) : k.products.some((p) => !p.isBundle) && (
                <Link to="/mandje" className="btn-dark h-12 px-5"><Icon.Check size={18} /> Alles zit in je mandje · bekijk mandje</Link>
              )}
              <span className="text-sm opacity-75">{k.products.length} producten{missing.length > 0 && missing.length < k.products.length ? ` · ${missing.length} nog niet in je mandje` : ''}</span>
            </div>
          </div>
          <Collage images={k.images} className="hidden sm:grid w-[260px]" />
        </div>
      </header>

      <section className="mt-6">
        {k.products.length ? <ProductGrid products={k.products} /> : <p className="text-grijs">Er zitten op dit moment geen beschikbare producten in deze collectie.</p>}
      </section>

      {others.length > 0 && (
        <section className="mt-12">
          <h2 className="mb-4 text-2xl font-extrabold">Meer inspiratie</h2>
          <OccasionTiles items={others} />
        </section>
      )}
    </div>
  );
}
