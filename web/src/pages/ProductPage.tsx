import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { dateShort, euro } from '../lib/format';
import { useConfig, useMe, useTitle } from '../lib/store';
import type { Product } from '../lib/types';
import { track } from '../lib/analytics';
import { Price, ProductRail, QtyControl, SoldOutBadge } from '../components/ProductCard';
import { DragonIcon, ErrorBox, Icon, PageLoader, PointsBadge, ProductImage, SectionTitle } from '../components/ui';

export default function ProductPage() {
  const { slug } = useParams();
  const { data: cfg } = useConfig();
  const { me } = useMe();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['product', slug],
    queryFn: () => api.get<{ product: Product; related: Product[]; bundleItems: { name: string; slug: string; qty: number }[] }>(`/products/${slug}`),
  });
  useTitle(data?.product.name ?? 'Product');
  const pid = data?.product.id;
  useEffect(() => { if (pid) track.productView(pid); }, [pid]);
  if (isLoading) return <PageLoader />;
  if (error || !data) return <div className="container-x"><ErrorBox error={error} retry={refetch} /></div>;
  const p = data.product;
  const loyalty = cfg?.loyalty.enabled;

  return (
    <div className="container-x py-6">
      <nav className="text-sm text-grijs mb-4" aria-label="Kruimelpad">
        <Link to="/" className="hover:text-inkt">Home</Link> / <Link to="/winkel" className="hover:text-inkt">Winkel</Link>
        {p.categorySlug && <> / <Link to={`/winkel/${p.categorySlug}`} className="hover:text-inkt">{p.categoryName}</Link></>}
      </nav>
      <div className="grid gap-8 md:grid-cols-2 lg:gap-14">
        <div className="relative">
          <ProductImage src={p.imageUrl} alt={p.name} lazy={false} className="rounded-3xl" imgClassName={!p.available ? 'opacity-50 grayscale' : ''} />
          <SoldOutBadge p={p} large />
          <div className="absolute left-4 top-4 flex gap-2">
            {p.promo && <span className="badge bg-vuur text-white text-sm px-3 py-1">−{p.discountPercent}%</span>}
            {p.isNew && <span className="badge bg-nacht text-white text-sm px-3 py-1">Nieuw</span>}
          </div>
          {p.imageCredit && <ImageCredit p={p} />}
        </div>
        <div className="flex flex-col">
          <h1 className="text-3xl sm:text-4xl font-extrabold leading-tight">{p.name}</h1>
          <p className="text-grijs mt-1">{p.unitLabel}{p.unitPriceLabel ? ` · ${p.unitPriceLabel}` : ''}</p>
          <div className="mt-5"><Price p={p} large /></div>
          {p.promo && p.promoEndsAt && <p className="mt-2 text-sm font-semibold text-vuur">Actie geldig t/m {dateShort(p.promoEndsAt)}</p>}
          {loyalty && p.points > 0 && (
            <div className="mt-4 rounded-2xl bg-gloed-soft p-4 flex items-start gap-3">
              <DragonIcon size={40} className="shrink-0 text-gloed-inkt" />
              <div className="text-sm"><PointsBadge points={p.points} className="text-sm" />
                <p className="mt-1">{me ? 'Worden bijgeschreven na bezorging.' : <><Link to="/registreren" className="font-semibold underline">Maak een account</Link> om punten te sparen.</>}</p></div>
            </div>
          )}
          <div className="mt-6 max-w-sm"><QtyControl product={p} size="lg" full /></div>
          {p.lowStock && <p className="mt-2 text-sm font-semibold text-vuur">Bijna uitverkocht: nog {p.lowStock} op voorraad</p>}
          {p.stockStatus === 'uitverkocht' && (
            <p className="mt-3 max-w-sm rounded-2xl bg-tegel p-4 text-sm" role="status">
              <strong>Tijdelijk uitverkocht.</strong> Dit product kun je nu niet bestellen. We vullen de voorraad zo snel mogelijk aan.
            </p>
          )}
          {p.stockStatus === 'niet_beschikbaar' && (
            <p className="mt-3 max-w-sm rounded-2xl bg-tegel p-4 text-sm" role="status">Dit product is op dit moment niet beschikbaar.</p>
          )}
          {p.ageRestricted && (
            <p className="mt-5 flex items-start gap-2 rounded-2xl border border-lijn bg-kaart p-4 text-sm">
              <Icon.Shield size={18} className="shrink-0 mt-0.5" /><span><strong>18+</strong> — Dit product verkopen we alleen aan meerderjarigen. De bezorger vraagt bij aflevering altijd om een geldig identiteitsbewijs. <Link to="/alcohol" className="underline">Meer info</Link></span>
            </p>
          )}
          {data.bundleItems.length > 0 && (
            <div className="mt-6">
              <h2 className="font-bold mb-2">In dit pakket</h2>
              <ul className="card divide-y divide-lijn">{data.bundleItems.map((b) => <li key={b.slug} className="flex justify-between px-4 py-3 text-[15px]"><Link to={`/product/${b.slug}`} className="hover:underline">{b.name}</Link><span className="text-grijs">{b.qty}×</span></li>)}</ul>
            </div>
          )}
          <div className="mt-6">
            <h2 className="font-bold mb-1">Omschrijving</h2>
            <p className="text-[15px] leading-relaxed text-inkt/85 whitespace-pre-line">{p.description}</p>
          </div>
          <ul className="mt-6 grid grid-cols-2 gap-2 text-sm">
            <li className="flex items-center gap-2 rounded-xl bg-kaart p-3"><Icon.Bolt size={16} className="text-vuur" /> Bezorgd binnen ±{cfg?.delivery.zones[0]?.eta_minutes ?? 30} min</li>
            {cfg && cfg.delivery.freeDeliveryFromCents > 0 && <li className="flex items-center gap-2 rounded-xl bg-kaart p-3"><Icon.Truck size={16} className="text-vuur" /> Gratis bezorging vanaf {euro(cfg.delivery.freeDeliveryFromCents)}</li>}
          </ul>
        </div>
      </div>
      {data.related.length > 0 && <section className="mt-14"><SectionTitle title="Past er goed bij" to={p.categorySlug ? `/winkel/${p.categorySlug}` : undefined} /><ProductRail products={data.related} /></section>}
    </div>
  );
}

const LICENSE_URLS: Record<string, string> = { 'CC BY-SA 3.0': 'https://creativecommons.org/licenses/by-sa/3.0/deed.nl' };

function ImageCredit({ p }: { p: Product }) {
  const licenseUrl = p.imageLicense ? LICENSE_URLS[p.imageLicense] : undefined;
  return (
    <p className="mt-2 text-xs text-grijs">
      {p.imageSourceUrl ? <a href={p.imageSourceUrl} target="_blank" rel="noopener noreferrer" className="underline hover:text-inkt">{p.imageCredit}</a> : p.imageCredit}
      {p.imageLicense && <> · {licenseUrl ? <a href={licenseUrl} target="_blank" rel="noopener noreferrer license" className="underline hover:text-inkt">{p.imageLicense}</a> : p.imageLicense}</>}
    </p>
  );
}
