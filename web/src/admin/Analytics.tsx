// Website Analytics: real, aggregated data from the analytics_sessions/analytics_events tables (visitors who accepted
// analytics) and the orders table (all paid orders). No sample or placeholder numbers: empty data shows as empty.
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { euro } from '../lib/format';
import { ErrorBox, PageLoader, ProductImage } from '../components/ui';
import { PageHead, Stat } from './kit';

type Range = 'today' | '7d' | '30d' | '90d' | 'all';
const RANGES: [Range, string][] = [['today', 'Vandaag'], ['7d', 'Afgelopen 7 dagen'], ['30d', 'Afgelopen 30 dagen'], ['90d', 'Afgelopen 90 dagen'], ['all', 'Alles']];

type Point = { at: string; visits: number; visitors: number; pageViews: number; productViews: number; productClicks: number; addToCart: number; orders: number; revenueCents: number; avgSessionSeconds: number };
type ProductRow = { id: string; name: string; slug: string; imageUrl: string | null; category: string | null; views: number; clicks: number; added: number; removed: number; sold: number; orders: number; conversion: number | null };
type Report = {
  range: Range; from: string; bucket: 'hour' | 'day' | 'week';
  overview: { visits: number; visitors: number; returningVisits: number; pageViews: number; avgSessionSeconds: number; productViews: number; orders: number; trackedOrders: number; revenueCents: number; conversion: number; checkoutAbandonment: number };
  devices: Partial<Record<'mobile' | 'tablet' | 'desktop', number>>;
  series: Point[];
  funnel: { visits: number; productViews: number; addToCart: number; checkout: number; orders: number };
  pages: { path: string; views: number; avgSeconds: number }[];
  categories: { name: string; views: number; added: number }[];
  products: ProductRow[];
  trackingSince: string | null;
};

const nf = new Intl.NumberFormat('nl-NL');
const n = (v: number) => nf.format(v);
export function duration(sec: number) {
  if (!sec) return '0 s';
  const m = Math.floor(sec / 60), s = Math.round(sec % 60);
  return m ? `${m} min ${String(s).padStart(2, '0')} s` : `${s} s`;
}
function bucketLabel(at: string, bucket: Report['bucket'], long = false) {
  const d = new Date(at);
  if (bucket === 'hour') return `${String(d.getHours()).padStart(2, '0')}:00`;
  if (bucket === 'week') return `${long ? 'week van ' : ''}${d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })}`;
  return d.toLocaleDateString('nl-NL', long ? { weekday: 'short', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short' });
}

const PAGE_NAMES: Record<string, string> = { '/': 'Home', '/winkel': 'Winkel', '/aanbiedingen': 'Aanbiedingen', '/zoeken': 'Zoeken', '/mandje': 'Winkelmandje', '/afrekenen': 'Afrekenen', '/inloggen': 'Inloggen', '/registreren': 'Account aanmaken', '/account': 'Mijn account', '/hulp': 'Klantenservice', '/bezorging': 'Bezorging', '/spaarpunten': 'Spaarpunten' };
const pageName = (p: string) => PAGE_NAMES[p] ?? (p.startsWith('/product/') ? `Product: ${p.slice(9)}` : p.startsWith('/winkel/') ? `Categorie: ${p.slice(8)}` : p.startsWith('/collectie/') ? `Collectie: ${p.slice(11)}` : p.startsWith('/bestelling/') ? 'Bestelling volgen' : p);

// ───────── Charts (plain SVG, theme-aware through the site's CSS variables) ─────────
// Series colours: single series use the brand accent; the 3-series chart uses a validated categorical palette
// (blue / orange / aqua, CVD-checked for light and dark) with a legend and a table view.
const SERIES = ['var(--viz-1)', 'var(--viz-2)', 'var(--viz-3)'];

type Line = { key: keyof Point; label: string; color: string; format?: (v: number) => string };

function TimeChart({ data, lines, bucket, height = 180, bars = false }: { data: Point[]; lines: Line[]; bucket: Report['bucket']; height?: number; bars?: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const W = 640, H = height, L = 40, R = 10, T = 12, B = 24;
  const max = Math.max(1, ...data.flatMap((d) => lines.map((l) => Number(d[l.key]) || 0)));
  const nice = niceMax(max);
  const x = (i: number) => (data.length <= 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (data.length - 1));
  const bw = Math.max(2, Math.min(28, ((W - L - R) / Math.max(1, data.length)) * 0.6));
  const xb = (i: number) => L + ((i + 0.5) * (W - L - R)) / data.length;
  const y = (v: number) => T + (H - T - B) * (1 - v / nice);
  const ticks = [0, nice / 2, nice];
  const every = Math.max(1, Math.ceil(data.length / 7));
  const fmt = lines[0].format ?? n;
  function onMove(e: React.PointerEvent) {
    const r = ref.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = bars ? Math.floor(((px - L) / (W - L - R)) * data.length) : Math.round(((px - L) / (W - L - R)) * (data.length - 1));
    setHover(Math.max(0, Math.min(data.length - 1, i)));
  }
  const hx = hover == null ? 0 : bars ? xb(hover) : x(hover);
  return (
    <div className="relative">
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="w-full h-auto touch-none select-none" onPointerMove={onMove} onPointerLeave={() => setHover(null)} role="img"
        aria-label={`${lines.map((l) => l.label).join(', ')} per ${bucket === 'hour' ? 'uur' : bucket === 'week' ? 'week' : 'dag'}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--color-lijn)" strokeWidth={1} />
            <text x={L - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--color-grijs)">{fmt(t)}</text>
          </g>
        ))}
        {data.map((d, i) => i % every === 0 && (
          <text key={d.at} x={bars ? xb(i) : x(i)} y={H - 6} textAnchor="middle" fontSize={11} fill="var(--color-grijs)">{bucketLabel(d.at, bucket)}</text>
        ))}
        {bars ? data.map((d, i) => {
          const v = Number(d[lines[0].key]) || 0;
          const h = (H - T - B) * (v / nice);
          return v > 0 && <path key={d.at} d={roundTop(xb(i) - bw / 2, y(v), bw, h, Math.min(4, bw / 2))} fill={lines[0].color} opacity={hover == null || hover === i ? 1 : 0.55} />;
        }) : lines.map((l) => {
          const pts = data.map((d, i) => `${x(i)},${y(Number(d[l.key]) || 0)}`);
          return (
            <g key={String(l.key)}>
              {lines.length === 1 && <path d={`M${x(0)},${y(0)} L${pts.join(' L')} L${x(data.length - 1)},${y(0)} Z`} fill={l.color} opacity={0.1} />}
              <polyline points={pts.join(' ')} fill="none" stroke={l.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            </g>
          );
        })}
        {hover != null && (
          <g pointerEvents="none">
            <line x1={hx} x2={hx} y1={T} y2={H - B} stroke="var(--color-grijs)" strokeWidth={1} strokeDasharray="3 3" />
            {!bars && lines.map((l) => <circle key={String(l.key)} cx={hx} cy={y(Number(data[hover][l.key]) || 0)} r={4.5} fill={l.color} stroke="var(--color-kaart)" strokeWidth={2} />)}
          </g>
        )}
      </svg>
      {hover != null && (
        <div className="pointer-events-none absolute top-0 z-10 rounded-xl bg-nacht px-3 py-2 text-xs text-white shadow-[var(--shadow-pop)] whitespace-nowrap"
          style={{ left: `${(hx / W) * 100}%`, transform: `translateX(${hx / W > 0.6 ? 'calc(-100% - 10px)' : '10px'})` }}>
          <p className="font-semibold mb-1">{bucketLabel(data[hover].at, bucket, true)}</p>
          {lines.map((l) => (
            <p key={String(l.key)} className="flex items-center gap-2">
              {lines.length > 1 && <span className="size-2 rounded-full" style={{ background: l.color }} />}
              <span className="text-white/70">{l.label}</span><span className="ml-auto pl-3 font-semibold tabular-nums">{(l.format ?? n)(Number(data[hover][l.key]) || 0)}</span>
            </p>
          ))}
        </div>
      )}
      {lines.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-4 text-xs text-grijs">
          {lines.map((l) => <span key={String(l.key)} className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: l.color }} />{l.label}</span>)}
        </div>
      )}
    </div>
  );
}
function niceMax(v: number) {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
function roundTop(x: number, y: number, w: number, h: number, r: number) {
  r = Math.min(r, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

function Card({ title, sub, children, action }: { title: string; sub?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="card p-5 min-w-0">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div><h2 className="font-bold">{title}</h2>{sub && <p className="text-xs text-grijs mt-0.5">{sub}</p>}</div>{action}
      </div>
      {children}
    </section>
  );
}

function Funnel({ f }: { f: Report['funnel'] }) {
  const steps: [string, number][] = [['Bezoek aan de website', f.visits], ['Product bekeken', f.productViews], ['In winkelmandje gelegd', f.addToCart], ['Afrekenen gestart', f.checkout], ['Bestelling afgerond', f.orders]];
  const top = Math.max(1, f.visits);
  return (
    <ol className="space-y-3">
      {steps.map(([label, v], i) => {
        const prev = i ? steps[i - 1][1] : null;
        const step = prev ? Math.round((v / prev) * 1000) / 10 : null;
        return (
          <li key={label}>
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="font-medium">{i + 1}. {label}</span>
              <span className="tabular-nums"><strong>{n(v)}</strong>{step != null && <span className="text-grijs"> · {prev ? `${String(step).replace('.', ',')}% van vorige stap` : '—'}</span>}</span>
            </div>
            <div className="mt-1 h-3 rounded-full bg-tegel overflow-hidden"><div className="h-full rounded-full bg-vuur" style={{ width: `${(v / top) * 100}%` }} /></div>
            {prev != null && prev > v && <p className="mt-0.5 text-xs text-grijs">{n(prev - v)} sessies haakten hier af</p>}
          </li>
        );
      })}
    </ol>
  );
}

function Devices({ d }: { d: Report['devices'] }) {
  const parts: [string, number, string][] = [['Mobiel', d.mobile ?? 0, SERIES[0]], ['Desktop', d.desktop ?? 0, SERIES[1]], ['Tablet', d.tablet ?? 0, SERIES[2]]];
  const total = parts.reduce((a, p) => a + p[1], 0);
  if (!total) return <p className="text-sm text-grijs">Nog geen bezoeken in deze periode.</p>;
  return (
    <div>
      <div className="flex h-4 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={parts.map(([l, v]) => `${l} ${Math.round((v / total) * 100)}%`).join(', ')}>
        {parts.filter((p) => p[1] > 0).map(([l, v, c]) => <div key={l} style={{ width: `${(v / total) * 100}%`, background: c }} title={`${l}: ${n(v)}`} />)}
      </div>
      <ul className="mt-3 space-y-1.5 text-sm">
        {parts.map(([l, v, c]) => (
          <li key={l} className="flex items-center gap-2"><span className="size-2.5 rounded-full" style={{ background: c }} />{l}
            <span className="ml-auto tabular-nums"><strong>{Math.round((v / total) * 100)}%</strong> <span className="text-grijs">({n(v)})</span></span></li>
        ))}
      </ul>
    </div>
  );
}

function Ranking({ rows, value, unit, empty }: { rows: ProductRow[]; value: (r: ProductRow) => number; unit: string; empty: string }) {
  const list = rows.filter((r) => value(r) > 0).sort((a, b) => value(b) - value(a)).slice(0, 5);
  if (!list.length) return <p className="text-sm text-grijs">{empty}</p>;
  const max = value(list[0]);
  return (
    <ol className="space-y-2.5">
      {list.map((r, i) => (
        <li key={r.id} className="flex items-center gap-3 text-sm">
          <span className="w-4 text-grijs tabular-nums">{i + 1}</span>
          <ProductImage src={r.imageUrl} className="size-9 shrink-0 rounded-lg" />
          <div className="min-w-0 flex-1">
            <div className="flex justify-between gap-2"><Link to={`/beheer/producten/${r.id}`} className="truncate font-medium hover:underline">{r.name}</Link><span className="shrink-0 tabular-nums font-semibold">{n(value(r))} <span className="font-normal text-grijs">{unit}</span></span></div>
            <div className="mt-1 h-1.5 rounded-full bg-tegel"><div className="h-full rounded-full bg-vuur" style={{ width: `${(value(r) / max) * 100}%` }} /></div>
          </div>
        </li>
      ))}
    </ol>
  );
}

type SortKey = 'views' | 'clicks' | 'added' | 'sold' | 'conversion';
function ProductTable({ rows }: { rows: ProductRow[] }) {
  const [sort, setSort] = useState<SortKey>('views');
  const [all, setAll] = useState(false);
  const sorted = useMemo(() => [...rows].sort((a, b) => (Number(b[sort]) || 0) - (Number(a[sort]) || 0)), [rows, sort]);
  const shown = all ? sorted : sorted.slice(0, 15);
  const Th = ({ k, children }: { k: SortKey; children: ReactNode }) => (
    <th className="px-3 py-2 text-right" aria-sort={sort === k ? 'descending' : 'none'}>
      <button type="button" className={`font-semibold ${sort === k ? 'text-inkt' : ''}`} onClick={() => setSort(k)}>{children}{sort === k ? ' ↓' : ''}</button>
    </th>
  );
  if (!rows.length) return <p className="text-sm text-grijs">Nog geen productactiviteit in deze periode.</p>;
  return (
    <div className="overflow-x-auto -mx-5">
      <table className="w-full text-sm">
        <thead><tr className="text-left text-grijs border-b border-lijn"><th className="px-5 py-2">Product</th><Th k="views">Weergaven</Th><Th k="clicks">Klikken</Th><Th k="added">In mandje</Th><Th k="sold">Verkocht</Th><Th k="conversion">Conversie</Th></tr></thead>
        <tbody className="divide-y divide-lijn">
          {shown.map((r) => (
            <tr key={r.id} className="hover:bg-maan">
              <td className="px-5 py-2"><Link to={`/beheer/producten/${r.id}`} className="flex items-center gap-3"><ProductImage src={r.imageUrl} className="size-9 shrink-0 rounded-lg" /><span><span className="font-medium hover:underline">{r.name}</span>{r.category && <span className="block text-xs text-grijs">{r.category}</span>}</span></Link></td>
              <td className="px-3 text-right tabular-nums">{n(r.views)}</td>
              <td className="px-3 text-right tabular-nums">{n(r.clicks)}</td>
              <td className="px-3 text-right tabular-nums">{n(r.added)}</td>
              <td className="px-3 text-right tabular-nums font-semibold">{n(r.sold)}</td>
              <td className="px-3 pr-5 text-right tabular-nums">{r.conversion == null ? '—' : `${String(r.conversion).replace('.', ',')}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {sorted.length > 15 && <button type="button" className="btn-ghost btn-sm mx-5 mt-3" onClick={() => setAll(!all)}>{all ? 'Minder tonen' : `Alle ${sorted.length} producten tonen`}</button>}
      <p className="px-5 mt-3 text-xs text-grijs">Verkocht = stuks in betaalde bestellingen in deze periode (alle klanten). Conversie = deel van de bezoeken waarin het product bekeken werd en die in een bestelling met dit product eindigden.</p>
    </div>
  );
}

export function Analytics() {
  const [range, setRange] = useState<Range>('7d');
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['admin', 'analytics', range], queryFn: () => api.get<Report>(`/admin/analytics?range=${range}`), refetchInterval: 60_000,
  });
  return (
    <div className="viz-root">
      <PageHead title="Website Analytics" sub="Wat bezoekers doen op Nachtdraken. Echte, anonieme gegevens; vernieuwt elke minuut." />
      <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Periode">
        {RANGES.map(([v, l]) => <button key={v} role="tab" aria-selected={range === v} className={`chip ${range === v ? 'chip-active' : ''}`} onClick={() => setRange(v)}>{l}</button>)}
        {isFetching && !isLoading && <span className="self-center text-xs text-grijs">Bijwerken…</span>}
      </div>
      {isLoading ? <PageLoader /> : error || !data ? <ErrorBox error={error} retry={refetch} /> : <Body r={data} />}
    </div>
  );
}

function Body({ r }: { r: Report }) {
  const o = r.overview;
  const pct = (v: number) => `${String(v).replace('.', ',')}%`;
  const products = r.products;
  const interestNoSale = products.filter((p) => p.views >= 5 && p.sold <= Math.max(0, p.views * 0.05)).sort((a, b) => b.views - a.views).slice(0, 5);
  return (
    <div className="space-y-4">
      {o.visits === 0 && (
        <div className="rounded-2xl bg-blauw-soft p-4 text-sm text-blauw-inkt">
          <strong>Nog geen bezoekgegevens in deze periode.</strong> Bezoeken worden pas gemeten als een bezoeker in de cookiemelding op “Accepteren” klikt.
          {r.trackingSince ? ` Gemeten sinds ${new Date(r.trackingSince).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' })}.` : ' Er is nog niets gemeten.'}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Websitebezoekers" value={n(o.visits)} sub="bezoeken (sessies)" accent />
        <Stat label="Unieke bezoekers" value={n(o.visitors)} sub={o.visits ? `${Math.round((o.returningVisits / o.visits) * 100)}% terugkerend` : 'schatting per browser'} />
        <Stat label="Paginaweergaven" value={n(o.pageViews)} sub={o.visits ? `${(o.pageViews / o.visits).toFixed(1).replace('.', ',')} per bezoek` : undefined} />
        <Stat label="Gem. sessieduur" value={duration(o.avgSessionSeconds)} sub="actieve tijd" />
        <Stat label="Productweergaven" value={n(o.productViews)} />
        <Stat label="Bestellingen" value={n(o.orders)} sub="betaald, alle klanten" />
        <Stat label="Conversiepercentage" value={pct(o.conversion)} sub={`${n(o.trackedOrders)} van ${n(o.visits)} bezoeken`} />
        <Stat label="Totale omzet" value={euro(o.revenueCents)} sub="na terugbetalingen" />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Websitebezoekers" sub="Bezoeken per periode"><TimeChart data={r.series} bucket={r.bucket} lines={[{ key: 'visits', label: 'Bezoeken', color: 'var(--color-vuur)' }]} /></Card>
        <Card title="Paginaweergaven"><TimeChart data={r.series} bucket={r.bucket} lines={[{ key: 'pageViews', label: 'Paginaweergaven', color: 'var(--color-vuur)' }]} /></Card>
        <Card title="Productinteracties" sub="Bekeken, aangeklikt en in het mandje gelegd">
          <TimeChart data={r.series} bucket={r.bucket} lines={[
            { key: 'productViews', label: 'Weergaven', color: SERIES[0] }, { key: 'productClicks', label: 'Klikken', color: SERIES[1] }, { key: 'addToCart', label: 'In mandje', color: SERIES[2] }]} />
        </Card>
        <Card title="Bestellingen" sub="Betaalde bestellingen (alle klanten)"><TimeChart bars data={r.series} bucket={r.bucket} lines={[{ key: 'orders', label: 'Bestellingen', color: 'var(--color-vuur)' }]} /></Card>
        <Card title="Conversietrechter" sub="Bezoeken die elke stap bereikten. Zo zie je waar bezoekers afhaken.">
          <Funnel f={r.funnel} />
          <p className="mt-3 text-sm">Afgebroken afrekenen: <strong>{pct(o.checkoutAbandonment)}</strong> <span className="text-grijs">van de gestarte checkouts eindigde zonder betaalde bestelling</span></p>
        </Card>
        <Card title="Gemiddelde sessieduur" sub="Alleen tijd waarin het tabblad zichtbaar was en gebruikt werd">
          <TimeChart data={r.series} bucket={r.bucket} lines={[{ key: 'avgSessionSeconds', label: 'Gem. sessieduur', color: 'var(--color-vuur)', format: duration }]} />
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Card title="Meest bekeken"><Ranking rows={products} value={(p) => p.views} unit="×" empty="Nog geen productweergaven." /></Card>
        <Card title="Meest aangeklikt"><Ranking rows={products} value={(p) => p.clicks} unit="×" empty="Nog geen klikken op producten." /></Card>
        <Card title="Vaakst in mandje"><Ranking rows={products} value={(p) => p.added} unit="st." empty="Nog niets in een mandje gelegd." /></Card>
        <Card title="Best verkocht"><Ranking rows={products} value={(p) => p.sold} unit="st." empty="Nog geen verkopen in deze periode." /></Card>
        <Card title="Veel interesse, weinig verkoop" sub="Minstens 5 weergaven, bijna geen verkoop. Kijk naar prijs, foto of voorraad.">
          {interestNoSale.length ? <Ranking rows={interestNoSale} value={(p) => p.views} unit="weergaven" empty="" /> : <p className="text-sm text-grijs">Geen opvallende producten.</p>}
        </Card>
        <Card title="Apparaten"><Devices d={r.devices} /></Card>
      </div>

      <Card title="Productanalyse" sub="Klik op een kolom om te sorteren"><ProductTable rows={products} /></Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Meest bezochte pagina’s">
          {r.pages.length ? (
            <table className="w-full text-sm"><thead><tr className="text-left text-grijs border-b border-lijn"><th className="py-2">Pagina</th><th className="text-right">Weergaven</th><th className="text-right">Gem. tijd</th></tr></thead>
              <tbody className="divide-y divide-lijn">{r.pages.map((p) => <tr key={p.path}><td className="py-2 pr-2"><span className="font-medium">{pageName(p.path)}</span><span className="block text-xs text-grijs">{p.path}</span></td><td className="text-right tabular-nums">{n(p.views)}</td><td className="text-right tabular-nums">{duration(p.avgSeconds)}</td></tr>)}</tbody></table>
          ) : <p className="text-sm text-grijs">Nog geen paginaweergaven.</p>}
        </Card>
        <Card title="Populairste categorieën" sub="Productweergaven per categorie">
          {r.categories.length ? (
            <table className="w-full text-sm"><thead><tr className="text-left text-grijs border-b border-lijn"><th className="py-2">Categorie</th><th className="text-right">Weergaven</th><th className="text-right">In mandje</th></tr></thead>
              <tbody className="divide-y divide-lijn">{r.categories.map((c) => <tr key={c.name}><td className="py-2 font-medium">{c.name}</td><td className="text-right tabular-nums">{n(c.views)}</td><td className="text-right tabular-nums">{n(c.added)}</td></tr>)}</tbody></table>
          ) : <p className="text-sm text-grijs">Nog geen categoriegegevens.</p>}
        </Card>
      </div>

      <p className="text-xs text-grijs">Bezoekcijfers tellen alleen bezoekers die analytics accepteerden; bestellingen en omzet tellen alle betaalde bestellingen. Er worden geen namen, e-mailadressen of IP-adressen opgeslagen. Gegevens worden na 13 maanden verwijderd.</p>
    </div>
  );
}
