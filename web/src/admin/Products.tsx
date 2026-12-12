import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../lib/api';
import { euro } from '../lib/format';
import { useDebounced } from '../lib/store';
import { ErrorBox, Field, Icon, Modal, PageLoader, ProductImage, Spinner } from '../components/ui';
import { ImageUpload, MoneyInput, PageHead, Toggle, fromLocalInput, toLocalInput, useAction } from './kit';

export function Products({ isAdmin }: { isAdmin: boolean }) {
  const [term, setTerm] = useState('');
  const [cat, setCat] = useState('');
  const [sp] = useSearchParams();
  const [filter, setFilter] = useState(sp.get('filter') ?? '');
  const q = useDebounced(term, 250);
  const cats = useQuery({ queryKey: ['admin', 'categories'], queryFn: () => api.get<{ categories: any[] }>('/admin/categories') });
  const { data, isLoading } = useQuery({ queryKey: ['admin', 'products', q, cat, filter], queryFn: () => api.get<{ products: any[] }>(`/admin/products${qs({ q, category: cat, filter })}`) });
  const patch = useAction((v: { id: string; body: any }) => api.patch(`/admin/products/${v.id}`, v.body), { ok: 'Bijgewerkt', invalidate: [['admin', 'products'], ['products'], ['home']] });
  return (
    <div>
      <PageHead title="Producten" sub="Wijzigingen zijn direct zichtbaar in de winkel" actions={<Link to="/beheer/producten/nieuw" className="btn-primary"><Icon.Plus size={16} /> Nieuw product</Link>} />
      <div className="card p-4">
        <div className="flex flex-wrap gap-2 mb-4">
          <input className="input input-sm max-w-xs" placeholder="Zoek product…" value={term} onChange={(e) => setTerm(e.target.value)} />
          <select className="input input-sm w-auto" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">Alle categorieën</option>{cats.data?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          {[['', 'Alles'], ['promo', 'In de aanbieding'], ['bundles', 'Pakketten'], ['soldout', 'Uitverkocht'], ['lowstock', 'Bijna uitverkocht'], ['unavailable', 'Niet beschikbaar'], ['nophoto', 'Zonder foto']].map(([v, l]) => <button key={v} className={`chip ${filter === v ? 'chip-active' : ''}`} onClick={() => setFilter(v)}>{l}</button>)}
        </div>
        {isLoading ? <PageLoader /> : (
          <div className="overflow-x-auto -mx-4">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-grijs border-b border-lijn"><th className="px-4 py-2">Product</th><th className="px-4">Categorie</th><th className="px-4 text-right">Prijs</th><th className="px-4 text-right">Punten</th><th className="px-4">Status</th><th className="px-4">Voorraad</th><th className="px-4">Online</th><th className="px-4" /></tr></thead>
              <tbody className="divide-y divide-lijn">
                {data?.products.map((p) => (
                  <tr key={p.id} className="hover:bg-maan">
                    <td className="px-4 py-2"><Link to={`/beheer/producten/${p.id}`} className="flex items-center gap-3"><ProductImage src={p.imageUrl} className="size-11 shrink-0 rounded-lg" /><span><span className="font-semibold hover:underline">{p.name}</span><span className="block text-xs text-grijs">{p.unitLabel}{p.isBundle ? ' · pakket' : ''}{p.ageRestricted ? ' · 18+' : ''}</span></span></Link></td>
                    <td className="px-4 text-grijs">{p.categoryName ?? '—'}</td>
                    <td className="px-4 text-right tabular-nums whitespace-nowrap">{p.promo ? <><span className="text-vuur font-semibold">{euro(p.effectivePriceCents)}</span> <s className="text-grijs">{euro(p.priceCents)}</s></> : euro(p.priceCents)}{p.raw.promo_price_cents != null && !p.promo && <span className="block text-xs text-grijs">actie gepland</span>}</td>
                    <td className="px-4 text-right">{p.points}</td>
                    <td className="px-4"><StockBadge status={p.raw.stock_status} /></td>
                    <td className="px-4"><div className="flex items-center gap-1.5"><StockCell p={p} onSave={(stock) => patch.mutate({ id: p.id, body: { stock } })} /><Replenish onAdd={(n) => patch.mutate({ id: p.id, body: { addStock: n } })} /></div></td>
                    <td className="px-4"><Toggle checked={p.raw.available} onChange={(v) => patch.mutate({ id: p.id, body: { available: v } })} /></td>
                    <td className="px-4 text-right"><Link to={`/beheer/producten/${p.id}`} className="btn-ghost btn-sm h-8">Bewerken</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data?.products.length === 0 && <p className="p-6 text-center text-grijs">Geen producten gevonden.</p>}
          </div>
        )}
      </div>
      {!isAdmin && <p className="mt-3 text-xs text-grijs">Producten verwijderen kan alleen een beheerder.</p>}
    </div>
  );
}

export const STOCK_LABELS: Record<string, [string, string]> = {
  op_voorraad: ['Op voorraad', 'bg-groen-soft text-groen'],
  bijna_uitverkocht: ['Bijna uitverkocht', 'bg-gloed-soft text-gloed-inkt'],
  uitverkocht: ['Uitverkocht', 'bg-rood-soft text-rood'],
  niet_beschikbaar: ['Niet beschikbaar', 'bg-tegel text-grijs'],
};
export function StockBadge({ status }: { status: string }) {
  const [label, cls] = STOCK_LABELS[status] ?? STOCK_LABELS.op_voorraad;
  return <span className={`badge whitespace-nowrap ${cls}`}>{label}</span>;
}

/** "+": add delivered stock on top of the CURRENT stock (orders placed meanwhile are never overwritten). */
function Replenish({ onAdd }: { onAdd: (n: number) => void }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState('');
  if (!open) return <button type="button" className="btn-ghost btn-sm h-8 px-2" title="Voorraad aanvullen" aria-label="Voorraad aanvullen" onClick={() => setOpen(true)}><Icon.Plus size={14} /></button>;
  const go = () => { const n = Number(v); if (n > 0) onAdd(n); setOpen(false); setV(''); };
  return (
    <span className="inline-flex items-center gap-1">
      <input autoFocus className="input input-sm w-16 h-8" placeholder="+ aantal" aria-label="Aantal erbij" value={v} onChange={(e) => setV(e.target.value.replace(/\D/g, ''))}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } if (e.key === 'Escape') setOpen(false); }} />
      <button type="button" className="btn-primary btn-sm h-8 px-2" onClick={go}>Erbij</button>
    </span>
  );
}

function StockCell({ p, onSave }: { p: any; onSave: (v: number | null) => void }) {
  const [v, setV] = useState(p.raw.stock == null ? '' : String(p.raw.stock));
  useEffect(() => setV(p.raw.stock == null ? '' : String(p.raw.stock)), [p.raw.stock]);
  const commit = () => { const n = v.trim() === '' ? null : Math.max(0, Number(v)); if (n !== p.raw.stock && !Number.isNaN(n)) onSave(n); };
  return <input className={`input input-sm w-20 h-8 ${p.raw.stock != null && p.raw.stock <= p.raw.low_stock_threshold ? 'border-vuur' : ''}`} placeholder="∞" aria-label="Voorraad" title="Leeg = voorraad niet bijhouden" value={v} onChange={(e) => setV(e.target.value.replace(/\D/g, ''))} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

const EMPTY = {
  name: '', slug: '', description: '', categoryId: null as string | null, priceCents: 0, promoPriceCents: null as number | null, promoStartsAt: null as string | null, promoEndsAt: null as string | null,
  depositCents: 0, unitLabel: '', unitPriceLabel: '', points: 0, imageUrl: null as string | null, imageCredit: '', imageSourceUrl: '', imageLicense: '', stock: null as number | null, stockBase: null as number | null | undefined, lowStockThreshold: 5, hideWhenSoldOut: false, available: true, ageRestricted: false,
  isBundle: false, featured: false, isNew: false, tags: [] as string[], sort: 0, bundleItems: [] as { productId: string; qty: number }[],
};

export function ProductEdit({ isAdmin }: { isAdmin: boolean }) {
  const { id } = useParams();
  const isNew = id === 'nieuw';
  const nav = useNavigate();
  const cats = useQuery({ queryKey: ['admin', 'categories'], queryFn: () => api.get<{ categories: any[] }>('/admin/categories') });
  const all = useQuery({ queryKey: ['admin', 'products', '', '', ''], queryFn: () => api.get<{ products: any[] }>('/admin/products') });
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin', 'product', id], queryFn: () => api.get<any>(`/admin/products/${id}`), enabled: !isNew, retry: false });
  const [f, setF] = useState(EMPTY);
  const [tags, setTags] = useState('');
  useEffect(() => {
    if (!data) return;
    const p = data.product;
    setF({ name: p.name, slug: p.slug, description: p.description, categoryId: p.category_id, priceCents: p.price_cents, promoPriceCents: p.promo_price_cents, promoStartsAt: p.promo_starts_at, promoEndsAt: p.promo_ends_at,
      depositCents: p.deposit_cents, unitLabel: p.unit_label, unitPriceLabel: p.unit_price_label, points: p.points, imageUrl: p.image_url, imageCredit: p.image_credit ?? '', imageSourceUrl: p.image_source_url ?? '', imageLicense: p.image_license ?? '', stock: p.stock, stockBase: p.stock, lowStockThreshold: p.low_stock_threshold ?? 5, hideWhenSoldOut: !!p.hide_when_sold_out, available: p.available, ageRestricted: p.age_restricted,
      isBundle: p.is_bundle, featured: p.featured, isNew: p.is_new, tags: p.tags, sort: p.sort, bundleItems: data.bundleItems.map((b: any) => ({ productId: b.product_id, qty: b.qty })) });
    setTags(p.tags.join(', '));
  }, [data]);
  const inv = [['admin', 'products'], ['admin', 'product', id!], ['products'], ['home'], ['product']];
  const save = useAction(() => (isNew ? api.post('/admin/products', { ...f, tags: tags.split(',').map((t) => t.trim()).filter(Boolean) }) : api.put(`/admin/products/${id}`, { ...f, tags: tags.split(',').map((t) => t.trim()).filter(Boolean) })),
    { ok: 'Product opgeslagen', invalidate: inv, onSuccess: (r) => isNew && nav(`/beheer/producten/${r.id}`, { replace: true }) });
  const del = useAction(() => api.del(`/admin/products/${id}`), { ok: 'Product verwijderd', invalidate: inv, onSuccess: () => nav('/beheer/producten') });
  if (!isNew && error) return <div className="space-y-4"><Link to="/beheer/producten" className="text-sm font-semibold underline">Terug naar producten</Link><ErrorBox error={error} retry={() => refetch()} /></div>;
  if (!isNew && (isLoading || !data)) return <PageLoader />;
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const lowest = data?.lowestPrice30dCents;
  const cat = cats.data?.categories.find((c) => c.id === f.categoryId);

  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
      <Link to="/beheer/producten" className="text-sm font-semibold text-grijs inline-flex items-center gap-1"><Icon.Back size={16} /> Producten</Link>
      <PageHead title={isNew ? 'Nieuw product' : f.name} sub={!isNew ? <>{data.sold} keer verkocht · <a href={`/product/${data.product.slug}`} target="_blank" rel="noreferrer" className="underline">Bekijk in winkel</a></> : undefined} actions={<>
        {!isNew && isAdmin && <button type="button" className="btn-ghost text-rood" onClick={() => confirm('Dit product verwijderen? Het verdwijnt uit de winkel; bestelgeschiedenis blijft bewaard.') && del.mutate(undefined)}>Verwijderen</button>}
        <button className="btn-primary" disabled={save.isPending}>{save.isPending ? <Spinner /> : 'Opslaan'}</button>
      </>} />
      <div className="grid gap-4 xl:grid-cols-[1.5fr_1fr]">
        <div className="space-y-4">
          <section className="card p-5 space-y-4">
            <Field label="Productnaam" htmlFor="pn"><input id="pn" className="input" required value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
            <Field label="Omschrijving" htmlFor="pd"><textarea id="pd" className="input" rows={5} value={f.description} onChange={(e) => set('description', e.target.value)} /></Field>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Inhoud / eenheid" hint="Bijv. 330 ml, 200 g, 6 stuks" htmlFor="pu"><input id="pu" className="input input-sm" value={f.unitLabel} onChange={(e) => set('unitLabel', e.target.value)} /></Field>
              <Field label="Prijs per eenheid" hint="Verplicht bij veel levensmiddelen, bijv. € 3,91/l" htmlFor="pup"><input id="pup" className="input input-sm" value={f.unitPriceLabel} onChange={(e) => set('unitPriceLabel', e.target.value)} /></Field>
            </div>
          </section>
          <section className="card p-5">
            <h2 className="font-bold mb-4">Prijs & actie</h2>
            <div className="grid sm:grid-cols-3 gap-4">
              <Field label="Prijs (incl. btw)" htmlFor="pp"><MoneyInput id="pp" value={f.priceCents} onChange={(c) => set('priceCents', c ?? 0)} /></Field>
              <Field label="Statiegeld" htmlFor="pdp"><MoneyInput id="pdp" value={f.depositCents} onChange={(c) => set('depositCents', c ?? 0)} /></Field>
              <Field label="Spaarpunten per stuk" htmlFor="ppt"><input id="ppt" type="number" min={0} className="input input-sm" value={f.points} onChange={(e) => set('points', Math.max(0, Number(e.target.value)))} /></Field>
            </div>
            <div className="mt-4 grid sm:grid-cols-3 gap-4 rounded-2xl bg-maan p-4">
              <Field label="Actieprijs" hint="Leeg = geen actie" htmlFor="ppr"><MoneyInput id="ppr" allowEmpty value={f.promoPriceCents} onChange={(c) => set('promoPriceCents', c)} /></Field>
              <Field label="Actie vanaf" htmlFor="pps"><input id="pps" type="datetime-local" className="input input-sm" value={toLocalInput(f.promoStartsAt)} onChange={(e) => set('promoStartsAt', fromLocalInput(e.target.value))} /></Field>
              <Field label="Actie t/m" htmlFor="ppe"><input id="ppe" type="datetime-local" className="input input-sm" value={toLocalInput(f.promoEndsAt)} onChange={(e) => set('promoEndsAt', fromLocalInput(e.target.value))} /></Field>
              {lowest != null && f.promoPriceCents != null && lowest < f.priceCents && (
                <p className="sm:col-span-3 text-xs text-gloed-inkt bg-gloed-soft rounded-lg p-2">Let op (Omnibus-regel): de laagste prijs in de afgelopen 30 dagen was {euro(lowest)}. De doorgestreepte “van”-prijs moet die laagste prijs zijn.</p>
              )}
            </div>
          </section>
          {f.isBundle && (
            <section className="card p-5">
              <h2 className="font-bold mb-3">Inhoud van het pakket</h2>
              <div className="space-y-2">
                {f.bundleItems.map((b, i) => (
                  <div key={i} className="flex gap-2">
                    <select className="input input-sm" value={b.productId} onChange={(e) => set('bundleItems', f.bundleItems.map((x, j) => (j === i ? { ...x, productId: e.target.value } : x)))}>
                      {all.data?.products.filter((p) => !p.isBundle).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                    <input type="number" min={1} className="input input-sm w-20" value={b.qty} onChange={(e) => set('bundleItems', f.bundleItems.map((x, j) => (j === i ? { ...x, qty: Math.max(1, Number(e.target.value)) } : x)))} />
                    <button type="button" className="text-rood px-2" aria-label="Verwijderen" onClick={() => set('bundleItems', f.bundleItems.filter((_, j) => j !== i))}><Icon.Trash size={16} /></button>
                  </div>
                ))}
              </div>
              <button type="button" className="btn-ghost btn-sm mt-3" onClick={() => { const first = all.data?.products.find((p) => !p.isBundle); if (first) set('bundleItems', [...f.bundleItems, { productId: first.id, qty: 1 }]); }}><Icon.Plus size={14} /> Product toevoegen</button>
              {f.bundleItems.length > 0 && all.data && <p className="mt-3 text-sm text-grijs">Losse waarde: {euro(f.bundleItems.reduce((a, b) => a + (all.data!.products.find((p) => p.id === b.productId)?.effectivePriceCents ?? 0) * b.qty, 0))} — pakketprijs {euro(f.priceCents)}</p>}
            </section>
          )}
        </div>
        <div className="space-y-4">
          <section className="card p-5 space-y-4">
            <h2 className="font-bold">Afbeelding</h2>
            <ImageUpload value={f.imageUrl} pending={!isNew && f.imageUrl !== data.product.image_url}
              onChange={(u) => setF((x) => ({ ...x, imageUrl: u, imageCredit: '', imageSourceUrl: '', imageLicense: '' }))} />
            {f.imageUrl && (
              <details open={!!f.imageCredit} className="text-sm">
                <summary className="cursor-pointer font-semibold">Bron en licentie {f.imageCredit ? '' : <span className="font-normal text-grijs">(optioneel)</span>}</summary>
                <div className="mt-3 space-y-3">
                  <Field label="Bronvermelding" htmlFor="pic"><input id="pic" className="input input-sm" maxLength={300} placeholder="Bijv. Foto: Coca-Cola Europacific Partners" value={f.imageCredit} onChange={(e) => set('imageCredit', e.target.value)} /></Field>
                  <Field label="Bron-URL" htmlFor="pis"><input id="pis" type="url" className="input input-sm" maxLength={500} placeholder="https://…" value={f.imageSourceUrl} onChange={(e) => set('imageSourceUrl', e.target.value)} /></Field>
                  <Field label="Licentie" htmlFor="pil"><input id="pil" className="input input-sm" maxLength={80} placeholder="Bijv. CC BY-SA 3.0 of Toestemming leverancier" value={f.imageLicense} onChange={(e) => set('imageLicense', e.target.value)} /></Field>
                  <p className="text-xs text-grijs">Verplicht bij foto’s onder een Creative Commons-licentie: de bronvermelding verschijnt dan onder de productfoto en op /beeldverantwoording. Bij een nieuwe foto worden deze velden leeggemaakt.</p>
                </div>
              </details>
            )}
          </section>
          <section className="card p-5 space-y-4">
            <Field label="Categorie" htmlFor="pc">
              <select id="pc" className="input input-sm" value={f.categoryId ?? ''} onChange={(e) => set('categoryId', e.target.value || null)}>
                <option value="">— Geen —</option>{cats.data?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
            {cat?.restriction === 'alcohol' && <p className="text-xs bg-gloed-soft rounded-lg p-2">Alcoholcategorie: dit product is automatisch 18+.</p>}
            {cat?.restriction === 'tobacco' && <p className="text-xs bg-rood-soft rounded-lg p-2">Tabak/e-sigaretten mogen in NL niet online worden verkocht; producten in deze categorie zijn niet bestelbaar.</p>}
          </section>
          <StockSection f={f} set={set} isNew={isNew} id={id!} movements={data?.movements ?? []} onReplenished={() => refetch()} />
          <section className="card p-5 space-y-4">
            <div className="space-y-3">
              <Toggle checked={f.ageRestricted} onChange={(v) => set('ageRestricted', v)} label="18+ (leeftijdscontrole)" />
              <Toggle checked={f.featured} onChange={(v) => set('featured', v)} label="Uitgelicht op homepage" />
              <Toggle checked={f.isNew} onChange={(v) => set('isNew', v)} label="Label “Nieuw”" />
              <Toggle checked={f.isBundle} onChange={(v) => set('isBundle', v)} label="Dit is een pakket (bundel)" />
            </div>
          </section>
          <section className="card p-5 space-y-4">
            <Field label="Zoekwoorden" hint="Gescheiden door komma's" htmlFor="ptg"><input id="ptg" className="input input-sm" value={tags} onChange={(e) => setTags(e.target.value)} /></Field>
            <Field label="Webadres (slug)" hint="Leeg = automatisch uit de naam" htmlFor="psl"><input id="psl" className="input input-sm" value={f.slug} onChange={(e) => set('slug', e.target.value)} /></Field>
            <Field label="Sorteervolgorde" htmlFor="pso"><input id="pso" type="number" className="input input-sm" value={f.sort} onChange={(e) => set('sort', Number(e.target.value))} /></Field>
          </section>
        </div>
      </div>
    </form>
  );
}

const MOVE_LABELS: Record<string, string> = { order: 'Bestelling', order_release: 'Vrijgegeven (geannuleerd/niet betaald)', retour: 'Retour', aangevuld: 'Aangevuld', correctie: 'Correctie', voorraadtelling: 'Voorraadtelling', admin: 'Beheer', 'nieuw product': 'Nieuw product' };

function StockSection({ f, set, isNew, id, movements, onReplenished }: { f: any; set: (k: any, v: any) => void; isNew: boolean; id: string; movements: any[]; onReplenished: () => void }) {
  const [add, setAdd] = useState('');
  const replenish = useAction((n: number) => api.patch(`/admin/products/${id}`, { addStock: n }), { ok: 'Voorraad aangevuld', invalidate: [['admin', 'products'], ['products'], ['home'], ['product']], onSuccess: (r) => { set('stock', r.stock); set('stockBase', r.stock); setAdd(''); onReplenished(); } });
  const tracked = f.stock !== null;
  const status = !f.available ? 'niet_beschikbaar' : !tracked ? 'op_voorraad' : f.stock <= 0 ? 'uitverkocht' : f.stock <= f.lowStockThreshold ? 'bijna_uitverkocht' : 'op_voorraad';
  return (
    <section className="card p-5 space-y-4">
      <div className="flex items-center justify-between gap-3"><h2 className="font-bold">Voorraad & beschikbaarheid</h2><StockBadge status={status} /></div>
      <Toggle checked={f.available} onChange={(v) => set('available', v)} label="Online beschikbaar (uit = “Niet beschikbaar”, niet te bestellen)" />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Huidige voorraad" hint="Leeg = niet bijhouden" htmlFor="pst"><input id="pst" className="input input-sm" inputMode="numeric" placeholder="∞" value={f.stock ?? ''} onChange={(e) => set('stock', e.target.value === '' ? null : Math.max(0, Number(e.target.value.replace(/\D/g, ''))))} /></Field>
        <Field label="“Bijna uitverkocht” vanaf" hint="Aantal stuks" htmlFor="plt"><input id="plt" className="input input-sm" inputMode="numeric" value={f.lowStockThreshold} onChange={(e) => set('lowStockThreshold', Math.max(0, Number(e.target.value.replace(/\D/g, '') || 0)))} /></Field>
      </div>
      {!isNew && (
        <div className="rounded-2xl bg-maan p-3">
          <p className="text-sm font-semibold">Levering binnen? Vul aan</p>
          <p className="text-xs text-grijs">Telt op bij de actuele voorraad, ook als er intussen besteld is. Is het product uitverkocht, dan is het daarna meteen weer te bestellen.</p>
          <div className="mt-2 flex gap-2">
            <input className="input input-sm w-28" inputMode="numeric" placeholder="Aantal" aria-label="Aantal aanvullen" value={add} onChange={(e) => setAdd(e.target.value.replace(/\D/g, ''))} />
            <button type="button" className="btn-dark btn-sm" disabled={!Number(add) || replenish.isPending} onClick={() => replenish.mutate(Number(add))}>{replenish.isPending ? <Spinner /> : <><Icon.Plus size={14} /> Aanvullen</>}</button>
          </div>
        </div>
      )}
      <Toggle checked={f.hideWhenSoldOut} onChange={(v) => set('hideWhenSoldOut', v)} label="Verbergen in winkel en zoeken zolang uitverkocht" />
      {!isNew && movements.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold">Laatste voorraadmutaties</summary>
          <ul className="mt-2 divide-y divide-lijn">
            {movements.map((m, i) => (
              <li key={i} className="flex justify-between gap-2 py-1.5">
                <span>{MOVE_LABELS[m.reason] ?? m.reason}<span className="block text-xs text-grijs">{new Date(m.created_at).toLocaleString('nl-NL', { dateStyle: 'short', timeStyle: 'short' })}</span></span>
                <span className="text-right tabular-nums"><span className={m.change > 0 ? 'text-groen font-semibold' : 'text-rood font-semibold'}>{m.change > 0 ? '+' : ''}{m.change}</span><span className="block text-xs text-grijs">→ {m.stock_after ?? '∞'}</span></span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

export function Categories({ isAdmin }: { isAdmin: boolean }) {
  const { data, isLoading } = useQuery({ queryKey: ['admin', 'categories'], queryFn: () => api.get<{ categories: any[] }>('/admin/categories') });
  const [edit, setEdit] = useState<any | null>(null);
  const inv = [['admin', 'categories'], ['config']];
  const save = useAction((v: any) => (v.id ? api.put(`/admin/categories/${v.id}`, v) : api.post('/admin/categories', v)), { ok: 'Categorie opgeslagen', invalidate: inv, onSuccess: () => setEdit(null) });
  const del = useAction((id: string) => api.del(`/admin/categories/${id}`), { ok: 'Categorie verwijderd', invalidate: inv });
  if (isLoading) return <PageLoader />;
  return (
    <div>
      <PageHead title="Categorieën" sub="Volgorde en namen zoals in de winkel" actions={isAdmin && <button className="btn-primary" onClick={() => setEdit({ name: '', description: '', color: '#EDEAE3', restriction: null, sort: (data?.categories.length ?? 0) + 1, active: true, imageUrl: null })}><Icon.Plus size={16} /> Nieuwe categorie</button>} />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {data?.categories.map((c) => (
          <div key={c.id} className="card p-4 flex items-center gap-3">
            <span className="size-12 rounded-xl shrink-0" style={{ background: c.color }} />
            <div className="flex-1 min-w-0">
              <p className="font-bold truncate">{c.name} {!c.active && <span className="badge bg-tegel">verborgen</span>} {c.restriction && <span className="badge bg-gloed">{c.restriction === 'alcohol' ? '18+' : 'geblokkeerd'}</span>}</p>
              <p className="text-xs text-grijs">{c.product_count} producten · volgorde {c.sort}</p>
            </div>
            {isAdmin && <><button className="btn-ghost btn-sm h-8" onClick={() => setEdit({ id: c.id, name: c.name, slug: c.slug, description: c.description, color: c.color, restriction: c.restriction, sort: c.sort, active: c.active, imageUrl: c.image_url })}>Bewerken</button>
              <button className="text-rood p-1" aria-label="Verwijderen" onClick={() => confirm(`Categorie "${c.name}" verwijderen?`) && del.mutate(c.id)}><Icon.Trash size={16} /></button></>}
          </div>
        ))}
      </div>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Categorie bewerken' : 'Nieuwe categorie'}>
        {edit && (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(edit); }}>
            <Field label="Naam" htmlFor="cn"><input id="cn" className="input input-sm" required value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Omschrijving" htmlFor="cd"><textarea id="cd" className="input" rows={2} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Kleur" htmlFor="cc"><input id="cc" type="color" className="h-10 w-full rounded-lg border border-lijn" value={edit.color} onChange={(e) => setEdit({ ...edit, color: e.target.value.toUpperCase() })} /></Field>
              <Field label="Volgorde" htmlFor="cs"><input id="cs" type="number" className="input input-sm" value={edit.sort} onChange={(e) => setEdit({ ...edit, sort: Number(e.target.value) })} /></Field>
            </div>
            <Field label="Beperking" hint="Alcohol = 18+ flow. Tabak = nooit online verkoopbaar (wettelijk verbod in NL)." htmlFor="cr">
              <select id="cr" className="input input-sm" value={edit.restriction ?? ''} onChange={(e) => setEdit({ ...edit, restriction: e.target.value || null })}><option value="">Geen</option><option value="alcohol">Alcohol (18+)</option><option value="tobacco">Tabak / e-sigaretten (geblokkeerd)</option></select>
            </Field>
            <Toggle checked={edit.active} onChange={(v) => setEdit({ ...edit, active: v })} label="Zichtbaar in de winkel" />
            <button className="btn-primary w-full" disabled={save.isPending}>{save.isPending ? <Spinner /> : 'Opslaan'}</button>
          </form>
        )}
      </Modal>
    </div>
  );
}
