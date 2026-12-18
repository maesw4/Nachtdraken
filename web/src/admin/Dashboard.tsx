import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { dateShort, euro, relative } from '../lib/format';
import { PageLoader } from '../components/ui';
import { PageHead, Stat, StatusBadge } from './kit';

function SalesChart({ series }: { series: { day: string; revenue: number; orders: number }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...series.map((s) => s.revenue));
  const W = 100 / series.length;
  return (
    <div>
      <div className="relative h-48 flex items-end gap-[2px]" onMouseLeave={() => setHover(null)}>
        {series.map((s, i) => (
          <div key={s.day} className="relative h-full flex items-end" style={{ width: `${W}%` }} onMouseEnter={() => setHover(i)}>
            <div className={`w-full rounded-t-md transition ${hover === i ? 'bg-vuur' : 'bg-nacht/80'}`} style={{ height: `${Math.max(1.5, (s.revenue / max) * 100)}%` }} />
          </div>
        ))}
        {hover != null && (
          <div className="pointer-events-none absolute -top-2 rounded-xl bg-nacht px-3 py-2 text-xs text-white shadow-lg" style={{ left: `min(calc(${hover * W}% - 20px), calc(100% - 140px))` }}>
            <p className="font-semibold">{dateShort(series[hover].day)}</p><p>{euro(series[hover].revenue)} · {series[hover].orders} bestellingen</p>
          </div>
        )}
      </div>
      <div className="mt-2 flex justify-between text-[11px] text-grijs"><span>{series[0] && dateShort(series[0].day)}</span><span>{series.at(-1) && dateShort(series.at(-1)!.day)}</span></div>
    </div>
  );
}

export default function Dashboard() {
  const [days, setDays] = useState(30);
  const { data, isLoading } = useQuery({ queryKey: ['admin', 'dashboard', days], queryFn: () => api.get<any>(`/admin/dashboard?days=${days}`), refetchInterval: 60_000 });
  if (isLoading || !data) return <PageLoader />;
  const st = Object.fromEntries(data.byStatus.map((s: any) => [s.status, s.n]));
  return (
    <div>
      <PageHead title="Dashboard" sub="Overzicht van je winkel" actions={
        <div className="flex gap-1 rounded-full bg-kaart p-1 shadow-[var(--shadow-card)]">
          {[7, 30, 90].map((d) => <button key={d} onClick={() => setDays(d)} className={`rounded-full px-3 py-1.5 text-sm font-semibold ${days === d ? 'bg-nacht text-white' : ''}`}>{d} dagen</button>)}
        </div>} />
      {(data.integrations.payments !== 'mollie' || data.integrations.email === 'log') && (
        <div className="mb-5 rounded-2xl bg-gloed-soft p-4 text-sm">
          <strong>Nog niet live-klaar:</strong>{' '}
          {data.integrations.payments === 'test' && <>betalingen draaien in <strong>testmodus</strong> (geen MOLLIE_API_KEY, ALLOW_TEST_PAYMENTS staat aan). </>}
          {!data.integrations.payments && <>online betalen staat <strong>uit</strong>: klanten kunnen nog niet afrekenen (geen MOLLIE_API_KEY). </>}
          {data.integrations.email === 'log' && <>E-mails worden <strong>niet verzonden</strong> maar alleen gelogd (geen e-mailprovider ingesteld, zie RESEND_SETUP.md). </>}
          Zie SUPABASE_SETUP.md (stap 8).
        </div>
      )}
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <Stat accent label={`Omzet (${days} d)`} value={euro(data.revenueCents)} sub="incl. btw, na terugbetalingen" />
        <Stat label="Bestellingen" value={data.orders} sub={`Vandaag: ${data.todayOrders} (${euro(data.todayRevenueCents)})`} />
        <Stat label="Gem. orderwaarde" value={euro(data.aovCents)} />
        <Stat label="Actieve klanten" value={data.activeCustomers} sub={`${data.returningCustomers} terugkerend · ${data.totalCustomers} totaal`} />
      </div>

      <div className="mt-4 grid gap-3 grid-cols-2 sm:grid-cols-4">
        {[['new', 'Nieuw'], ['preparing', 'In voorbereiding'], ['ready', 'Klaar'], ['out_for_delivery', 'Onderweg']].map(([k, l]) => (
          <Link key={k} to={`/beheer/bestellingen?status=${k}`} className="card p-4 hover:shadow-[var(--shadow-pop)]">
            <p className="text-sm text-grijs font-semibold">{l}</p><p className={`text-3xl font-extrabold ${k === 'new' && st[k] ? 'text-vuur' : ''}`}>{st[k] ?? 0}</p>
          </Link>
        ))}
      </div>

      <div className="mt-6 grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        <section className="card p-5"><h2 className="font-bold mb-4">Omzet per dag</h2><SalesChart series={data.series} /></section>
        <section className="card p-5">
          <h2 className="font-bold mb-3">Best verkocht ({days} d)</h2>
          {data.bestSellers.length === 0 ? <p className="text-sm text-grijs">Nog geen verkopen in deze periode.</p> : (
            <ol className="space-y-2">{data.bestSellers.map((b: any, i: number) => (
              <li key={b.name} className="flex items-center gap-3 text-sm"><span className="w-5 text-grijs font-bold">{i + 1}</span><span className="flex-1 truncate font-medium">{b.name}</span><span className="text-grijs">{b.qty}×</span><span className="w-20 text-right tabular-nums">{euro(b.revenue)}</span></li>
            ))}</ol>
          )}
        </section>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        <section className="card p-5">
          <div className="flex justify-between mb-3"><h2 className="font-bold">Recente bestellingen</h2><Link to="/beheer/bestellingen" className="text-sm font-semibold text-vuur">Alle bestellingen</Link></div>
          {data.recent.length === 0 ? <p className="text-sm text-grijs">Nog geen bestellingen.</p> : (
            <ul className="divide-y divide-lijn">{data.recent.map((o: any) => (
              <li key={o.number}><Link to={`/beheer/bestellingen/${o.number}`} className="flex items-center gap-3 py-2.5 text-sm hover:bg-maan -mx-2 px-2 rounded-lg">
                <span className="font-semibold w-28">{o.number}</span><span className="flex-1 truncate">{o.contact_name}</span><StatusBadge s={o.status} /><span className="w-20 text-right tabular-nums">{euro(o.total_cents)}</span><span className="hidden sm:block w-28 text-right text-grijs">{relative(o.created_at)}</span>
              </Link></li>
            ))}</ul>
          )}
        </section>
        <section className="space-y-4">
          <Link to="/beheer/klantenservice" className="card p-5 block hover:shadow-[var(--shadow-pop)]"><p className="text-sm text-grijs font-semibold">Open klantvragen</p><p className={`text-3xl font-extrabold ${data.openTickets ? 'text-vuur' : ''}`}>{data.openTickets}</p></Link>
          <div className="card p-5">
            <h2 className="font-bold mb-2">Lage voorraad</h2>
            {data.lowStock.length === 0 ? <p className="text-sm text-grijs">Geen producten met lage voorraad (of voorraad wordt niet bijgehouden).</p> : (
              <ul className="space-y-1 text-sm">{data.lowStock.map((p: any) => <li key={p.id} className="flex justify-between"><Link to={`/beheer/producten/${p.id}`} className="hover:underline">{p.name}</Link><span className={p.stock <= 0 ? 'text-rood font-bold' : 'text-vuur font-semibold'}>{p.stock}</span></li>)}</ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
