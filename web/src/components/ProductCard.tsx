import { Link } from 'react-router-dom';
import { track } from '../lib/analytics';
import { euro } from '../lib/format';
import { useCart, useConfig, useSetQty } from '../lib/store';
import type { Product } from '../lib/types';
import { Icon, ProductImage } from './ui';

export function useLineQty(productId: string) {
  const { data } = useCart();
  return data?.totals.lines.find((l) => l.productId === productId)?.qty ?? 0;
}

export function QtyControl({ product, size = 'md', full = false }: { product: Product; size?: 'md' | 'lg'; full?: boolean }) {
  const qty = useLineQty(product.id);
  const setQty = useSetQty();
  const { data: cfg } = useConfig();
  const closed = cfg && !cfg.opening.open;
  const h = size === 'lg' ? 'h-12' : 'h-10';
  // On a compact card the "Uitverkocht"/"Niet beschikbaar" badge over the photo says it already; no add button.
  if (!product.available && !full && (product.stockStatus === 'uitverkocht' || product.stockStatus === 'niet_beschikbaar')) return null;
  if (!product.available) {
    // Not orderable: a disabled control, so nothing can be added (the server refuses it as well).
    return (
      <button type="button" disabled aria-disabled="true" onClick={(e) => e.preventDefault()}
        className={`inline-flex ${h} items-center rounded-full bg-tegel px-3 text-xs font-semibold text-grijs cursor-not-allowed ${full ? 'w-full justify-center text-sm' : ''}`}>
        {product.unavailableReason ?? 'Niet beschikbaar'}
      </button>
    );
  }
  if (qty === 0) {
    return (
      <button
        className={`${h} ${full ? 'w-full rounded-full gap-2 px-5 font-semibold' : 'w-10 rounded-full'} grid place-items-center bg-vuur text-white hover:bg-vuur-dark active:scale-95 transition shadow-sm ${full ? 'inline-flex justify-center' : ''}`}
        aria-label={`${product.name} toevoegen aan winkelmandje`}
        onClick={(e) => { e.preventDefault(); setQty.mutate({ productId: product.id, qty: 1 }); }}
        title={closed ? 'We zijn nu gesloten — je kunt alvast je mandje vullen' : undefined}
      >
        <Icon.Plus size={size === 'lg' ? 22 : 20} />{full && <span>In mandje</span>}
      </button>
    );
  }
  const max = product.maxQty ?? 99;
  return (
    <div className={`${h} ${full ? 'w-full' : ''} inline-flex items-center justify-between rounded-full bg-nacht text-white shadow-sm`} onClick={(e) => e.preventDefault()}>
      <button className={`${h} w-10 grid place-items-center rounded-full hover:bg-white/10`} aria-label="Eén minder" onClick={() => setQty.mutate({ productId: product.id, qty: qty - 1 })}>
        {qty === 1 ? <Icon.Trash size={17} /> : <Icon.Minus size={18} />}
      </button>
      <span className="min-w-6 text-center font-bold tabular-nums" aria-live="polite">{qty}</span>
      <button className={`${h} w-10 grid place-items-center rounded-full hover:bg-white/10 disabled:opacity-40`} aria-label="Eén meer" disabled={qty >= max}
        onClick={() => setQty.mutate({ productId: product.id, qty: qty + 1 })}>
        <Icon.Plus size={18} />
      </button>
    </div>
  );
}

export function Price({ p, large = false }: { p: Product; large?: boolean }) {
  return (
    <div className="leading-tight">
      <div className="flex items-baseline gap-1.5 flex-wrap">
        <span className={`font-extrabold tabular-nums ${large ? 'text-3xl' : 'text-[17px]'} ${p.promo ? (large ? 'text-vuur' : 'rounded-md bg-gloed px-1.5 py-0.5 text-[#12122b]') : ''}`}>{euro(p.effectivePriceCents)}</span>
        {p.promo && <span className={`text-grijs line-through tabular-nums ${large ? 'text-lg' : 'text-xs'}`}>{euro(p.priceCents)}</span>}
      </div>
      {p.depositCents > 0 && <div className="text-[11px] text-grijs mt-0.5">+ {euro(p.depositCents)} statiegeld</div>}
    </div>
  );
}

/** Where on the site a product card was clicked (analytics): home, winkel, zoeken, collectie, product, … */
const listName = () => location.pathname.split('/')[1] || 'home';

export function SoldOutBadge({ p, large = false }: { p: Product; large?: boolean }) {
  if (p.available || (p.stockStatus !== 'uitverkocht' && p.stockStatus !== 'niet_beschikbaar')) return null;
  return (
    <span className="pointer-events-none absolute inset-0 grid place-items-center">
      <span className={`rounded-full bg-nacht/85 text-white font-extrabold uppercase tracking-wide shadow-sm backdrop-blur-sm ${large ? 'px-5 py-2 text-base' : 'px-3 py-1 text-[11px]'}`}>
        {p.stockStatus === 'uitverkocht' ? 'Uitverkocht' : 'Niet beschikbaar'}
      </span>
    </span>
  );
}

export function ProductCard({ p }: { p: Product }) {
  return (
    <Link to={`/product/${p.slug}`} onClick={() => track.productClick(p.id, listName())} className="group relative flex flex-col rounded-[20px] transition">
      <div className="relative">
        <ProductImage src={p.imageUrl} alt={p.name} className="rounded-[20px]" imgClassName={`group-hover:scale-[1.05] ${!p.available ? 'opacity-50 grayscale' : ''}`} />
        <SoldOutBadge p={p} />
        <div className="absolute left-2 top-2 flex flex-col items-start gap-1">
          {p.promo && <span className="badge bg-vuur text-white">−{p.discountPercent}%</span>}
          {p.isNew && <span className="badge bg-nacht text-white">Nieuw</span>}
          {p.ageRestricted && <span className="badge bg-kaart text-inkt border border-lijn">18+</span>}
        </div>
        {p.points > 0 && <span className="absolute right-2 top-2 badge bg-gloed text-nacht">+{p.points} pt</span>}
        <div className="absolute bottom-2 right-2"><QtyControl product={p} /></div>
      </div>
      <div className="flex flex-1 flex-col px-1 pt-2">
        <Price p={p} />
        <h3 className="mt-1 text-[14px] font-medium leading-snug line-clamp-2">{p.name}</h3>
        <p className="text-xs text-grijs mt-0.5">{p.unitLabel}{p.unitPriceLabel ? ` · ${p.unitPriceLabel}` : ''}</p>
        {p.lowStock && <p className="text-xs font-semibold text-vuur mt-0.5">Nog {p.lowStock} op voorraad</p>}
      </div>
    </Link>
  );
}

export function ProductGrid({ products }: { products: Product[] }) {
  return <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">{products.map((p) => <ProductCard key={p.id} p={p} />)}</div>;
}

export function ProductRail({ products }: { products: Product[] }) {
  return (
    <div className="-mx-4 sm:-mx-6 overflow-x-auto no-scrollbar snap-x scroll-px-4 sm:scroll-px-6">
      <div className="flex gap-3 px-4 sm:px-6 pb-2">
        {products.map((p) => <div key={p.id} className="w-[40%] min-w-[40%] sm:w-[200px] sm:min-w-[200px] snap-start"><ProductCard p={p} /></div>)}
      </div>
    </div>
  );
}
