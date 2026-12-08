import { ThemeChoice } from '../../lib/theme';
import { useState } from 'react';
import { Link, NavLink, Navigate, Outlet, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, downloadJson } from '../../lib/api';
import { dateShort, dateTime, euro, formatPostcode } from '../../lib/format';
import { useConfig, useLogout, useMe, useTitle, useToast } from '../../lib/store';
import { Empty, Field, Icon, Modal, PageLoader, Spinner, Stars } from '../../components/ui';
import OrderStatus from '../OrderStatus';

const STATUS_COLOR: Record<string, string> = {
  delivered: 'bg-groen-soft text-groen', cancelled: 'bg-tegel text-grijs', payment_failed: 'bg-rood-soft text-rood',
  awaiting_payment: 'bg-gloed-soft text-gloed-inkt',
};

export function AccountLayout() {
  const { me, loading } = useMe();
  const logout = useLogout();
  const { data: cfg } = useConfig();
  if (loading) return <PageLoader />;
  if (!me) return <Navigate to="/inloggen?terug=/account" replace />;
  const tabs = [
    { to: '/account', l: 'Overzicht', end: true }, { to: '/account/bestellingen', l: 'Bestellingen' },
    ...(cfg?.loyalty.enabled ? [{ to: '/account/punten', l: 'Spaarpunten' }] : []),
    { to: '/account/adressen', l: 'Adressen' }, { to: '/account/gegevens', l: 'Gegevens' },
  ];
  return (
    <div className="container-x py-6">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
        <div><p className="text-grijs">Mijn account</p><h1 className="text-3xl sm:text-4xl font-extrabold">Hoi {me.name.split(' ')[0]}!</h1></div>
        <div className="flex gap-2">
          {me.role !== 'customer' && <Link to="/beheer" className="btn-dark btn-sm">Beheerpaneel</Link>}
          <button className="btn-ghost btn-sm" onClick={logout}><Icon.Logout size={16} /> Uitloggen</button>
        </div>
      </div>
      {!me.emailVerified && <VerifyBanner />}
      <div className="-mx-4 sm:mx-0 overflow-x-auto no-scrollbar mb-6"><nav className="flex gap-2 px-4 sm:px-0" aria-label="Accountmenu">
        {tabs.map((t) => <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => `chip ${isActive ? 'chip-active' : ''}`}>{t.l}</NavLink>)}
      </nav></div>
      <Outlet />
    </div>
  );
}

function VerifyBanner() {
  const toast = useToast();
  const [sent, setSent] = useState(false);
  return (
    <div className="mb-5 rounded-2xl bg-gloed-soft p-4 flex flex-wrap items-center justify-between gap-3 text-sm">
      <p><strong>Bevestig je e-mailadres.</strong> Daarna koppelen we ook eerdere gastbestellingen met dit adres aan je account.</p>
      <button className="btn-dark btn-sm" disabled={sent} onClick={async () => { try { await api.post('/auth/resend-verification'); setSent(true); toast.show('Verificatiemail verstuurd.'); } catch (e) { toast.show((e as ApiError).message, 'error'); } }}>{sent ? 'Verstuurd' : 'Opnieuw versturen'}</button>
    </div>
  );
}

export function AccountOverview() {
  useTitle('Mijn account');
  const [sp] = useSearchParams();
  const { data: cfg } = useConfig();
  const { data } = useQuery({ queryKey: ['account'], queryFn: () => api.get<any>('/account') });
  const orders = useQuery({ queryKey: ['my-orders'], queryFn: () => api.get<{ orders: any[] }>('/account/orders') });
  const u = data?.user;
  const next = cfg?.loyalty.rewards.find((r) => r.points_cost > (u?.pointsBalance ?? 0));
  return (
    <div className="space-y-6">
      {sp.get('welkom') && <div className="rounded-2xl bg-groen-soft p-4 font-medium">Welkom bij Nachtdraken! Je account is aangemaakt{cfg?.loyalty.welcomePoints ? ` en je welkomstpunten staan klaar` : ''}.</div>}
      <div className="grid gap-4 sm:grid-cols-3">
        {cfg?.loyalty.enabled && (
          <Link to="/account/punten" className="rounded-3xl bg-gloed p-5 sm:col-span-1">
            <p className="text-sm font-semibold">Spaarpunten</p>
            <p className="text-5xl font-extrabold mt-1 tabular-nums">{u?.pointsBalance ?? '—'}</p>
            {next ? <p className="mt-2 text-sm">Nog {next.points_cost - (u?.pointsBalance ?? 0)} punten tot {next.name}</p> : <p className="mt-2 text-sm">Je kunt punten inwisselen bij het afrekenen!</p>}
          </Link>
        )}
        <div className="card p-5"><p className="text-sm text-grijs font-semibold">Bestellingen</p><p className="text-4xl font-extrabold mt-1">{data?.stats.orderCount ?? '—'}</p></div>
        <div className="card p-5"><p className="text-sm text-grijs font-semibold">Totaal besteld</p><p className="text-4xl font-extrabold mt-1">{data ? euro(data.stats.totalSpentCents) : '—'}</p></div>
      </div>
      <section>
        <div className="flex justify-between items-end mb-3"><h2 className="text-xl font-bold">Recente bestellingen</h2><Link to="/account/bestellingen" className="text-sm font-semibold text-vuur">Alles bekijken</Link></div>
        <OrderList orders={(orders.data?.orders ?? []).slice(0, 3)} loading={orders.isLoading} />
      </section>
    </div>
  );
}

function OrderList({ orders, loading }: { orders: any[]; loading: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  if (loading) return <PageLoader />;
  if (!orders.length) return <div className="card"><Empty title="Nog geen bestellingen" text="Je eerste bestelling staat hier zodra je hebt besteld." action={<Link to="/winkel" className="btn-primary">Naar de winkel</Link>} /></div>;
  const reorder = async (n: string) => {
    setBusy(n);
    try { const r = await api.post<{ added: number }>(`/account/orders/${n}/reorder`); await qc.invalidateQueries({ queryKey: ['cart'] }); toast.show(`${r.added} producten in je mandje gezet`); nav('/mandje'); }
    catch (e) { toast.show((e as ApiError).message, 'error'); }
    setBusy(null);
  };
  return (
    <ul className="card divide-y divide-lijn">
      {orders.map((o) => (
        <li key={o.number} className="flex flex-wrap items-center gap-3 p-4">
          <div className="flex-1 min-w-[180px]">
            <Link to={`/account/bestellingen/${o.number}`} className="font-bold hover:underline">{o.number}</Link>
            <p className="text-sm text-grijs">{dateTime(o.created_at)} · {o.item_count} {o.item_count === 1 ? 'product' : 'producten'}</p>
          </div>
          <span className={`badge ${STATUS_COLOR[o.status] ?? 'bg-nacht text-white'}`}>{o.statusLabel}</span>
          <span className="font-bold tabular-nums w-20 text-right">{euro(o.total_cents)}</span>
          <div className="flex gap-2">
            <Link to={`/account/bestellingen/${o.number}`} className="btn-ghost btn-sm">Details</Link>
            {['delivered', 'cancelled', 'payment_failed'].includes(o.status) && <button className="btn-dark btn-sm" disabled={busy === o.number} onClick={() => reorder(o.number)}>{busy === o.number ? <Spinner className="size-4" /> : <><Icon.Repeat size={15} /> Opnieuw bestellen</>}</button>}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function AccountOrders() {
  useTitle('Mijn bestellingen');
  const { data, isLoading } = useQuery({ queryKey: ['my-orders'], queryFn: () => api.get<{ orders: any[] }>('/account/orders') });
  return <OrderList orders={data?.orders ?? []} loading={isLoading} />;
}

export function AccountOrderDetail() {
  const { number } = useParams();
  const [reviewOpen, setReviewOpen] = useState(false);
  const order = useQuery({ queryKey: ['order', number, null], queryFn: () => api.get<any>(`/orders/${number}`) });
  return (
    <div>
      <Link to="/account/bestellingen" className="inline-flex items-center gap-1 text-sm font-semibold text-grijs hover:text-inkt"><Icon.Back size={16} /> Alle bestellingen</Link>
      <div className="-mx-4 sm:-mx-6"><OrderStatus /></div>
      {order.data?.status === 'delivered' && (
        <div className="max-w-3xl mx-auto"><button className="btn-ghost" onClick={() => setReviewOpen(true)}><Icon.Star size={16} /> Beoordeel deze bestelling</button></div>
      )}
      <ReviewModal number={number!} open={reviewOpen} onClose={() => setReviewOpen(false)} />
    </div>
  );
}

function ReviewModal({ number, open, onClose }: { number: string; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [rating, setRating] = useState(5);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={onClose} title="Hoe was je bestelling?">
      <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await api.post(`/account/orders/${number}/review`, { rating, body }); toast.show('Bedankt voor je beoordeling! We plaatsen hem na controle.'); onClose(); } catch (err) { toast.show((err as ApiError).message, 'error'); } setBusy(false); }}>
        <div className="flex gap-1">{[1, 2, 3, 4, 5].map((n) => <button type="button" key={n} onClick={() => setRating(n)} aria-label={`${n} sterren`}><Stars n={n <= rating ? 1 : 0} size={30} /></button>)}</div>
        <textarea className="input" rows={4} placeholder="Vertel ons wat je ervan vond" value={body} onChange={(e) => setBody(e.target.value)} required minLength={5} />
        <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : 'Versturen'}</button>
      </form>
    </Modal>
  );
}

const TX_LABEL: Record<string, string> = { earn: 'Gespaard', redeem: 'Ingewisseld', redeem_reversal: 'Teruggezet', earn_reversal: 'Ingetrokken', adjustment: 'Correctie' };

export function AccountPoints() {
  useTitle('Spaarpunten');
  const { data, isLoading } = useQuery({ queryKey: ['my-points'], queryFn: () => api.get<any>('/account/points') });
  if (isLoading || !data) return <PageLoader />;
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_1.3fr]">
      <div className="space-y-4">
        <div className="rounded-3xl bg-gloed p-6">
          <p className="font-semibold">Je saldo</p>
          <p className="text-6xl font-extrabold tabular-nums">{data.balance}</p>
          <p className="text-sm mt-1">punten{data.pending > 0 ? ` · ${data.pending} punten onderweg (na bezorging)` : ''}</p>
          {data.balance < 0 && <p className="mt-2 text-sm font-medium">Je saldo is negatief door een terugbetaling. Je kunt weer inwisselen zodra het boven nul is.</p>}
        </div>
        <div className="card p-5">
          <h2 className="font-bold mb-3">Beloningen</h2>
          <ul className="space-y-2">
            {data.rewards.map((r: any) => {
              const can = data.balance >= r.points_cost;
              return (
                <li key={r.id} className={`flex items-center justify-between rounded-xl border p-3 ${can ? 'border-groen bg-groen-soft' : 'border-lijn'}`}>
                  <span><strong>{r.name}</strong><span className="block text-xs text-grijs">{r.points_cost} punten</span></span>
                  {can ? <Link to="/mandje" className="btn-dark btn-sm">Inwisselen</Link> : <span className="text-xs text-grijs">nog {r.points_cost - data.balance}</span>}
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-xs text-grijs">Je wisselt een beloning in bij het afrekenen. De korting geldt op producten (niet op bezorgkosten of statiegeld).</p>
        </div>
      </div>
      <div className="card p-5">
        <h2 className="font-bold mb-3">Puntengeschiedenis</h2>
        {data.transactions.length === 0 ? <p className="text-grijs text-sm">Nog geen transacties.</p> : (
          <ul className="divide-y divide-lijn">
            {data.transactions.map((t: any, i: number) => (
              <li key={i} className="flex items-center justify-between gap-3 py-3">
                <div><p className="font-medium">{t.description}</p><p className="text-xs text-grijs">{TX_LABEL[t.type]} · {dateShort(t.created_at)}{t.order_number ? ` · ${t.order_number}` : ''}</p></div>
                <span className={`font-bold tabular-nums ${t.points > 0 ? 'text-groen' : 'text-rood'}`}>{t.points > 0 ? '+' : ''}{t.points}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function AccountAddresses() {
  useTitle('Mijn adressen');
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isLoading } = useQuery({ queryKey: ['addresses'], queryFn: () => api.get<{ addresses: any[] }>('/account/addresses') });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ label: 'Thuis', postcode: '', houseNumber: '', addition: '', instructions: '', isDefault: false });
  const [busy, setBusy] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['addresses'] });
  if (isLoading) return <PageLoader />;
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {data?.addresses.map((a) => (
          <div key={a.id} className="card p-5">
            <div className="flex items-center justify-between"><p className="font-bold">{a.label}</p>{a.is_default && <span className="badge bg-nacht text-white">Standaard</span>}</div>
            <p className="mt-2 text-[15px]">{a.street} {a.house_number}{a.addition ? '-' + a.addition : ''}<br />{formatPostcode(a.postcode)} {a.city}</p>
            {a.instructions && <p className="text-sm text-grijs mt-1">“{a.instructions}”</p>}
            <div className="mt-4 flex gap-2">
              {!a.is_default && <button className="btn-ghost btn-sm" onClick={async () => { try { await api.post(`/account/addresses/${a.id}/default`); refresh(); } catch (e) { toast.show((e as ApiError).message, 'error'); } }}>Maak standaard</button>}
              <button className="btn-ghost btn-sm text-rood" onClick={async () => { if (confirm('Dit adres verwijderen?')) { try { await api.del(`/account/addresses/${a.id}`); refresh(); } catch (e) { toast.show((e as ApiError).message, 'error'); } } }}>Verwijderen</button>
            </div>
          </div>
        ))}
        <button onClick={() => setOpen(true)} className="rounded-[var(--radius-card)] border-2 border-dashed border-lijn p-5 text-left font-semibold hover:border-inkt min-h-36"><Icon.Plus /> Adres toevoegen</button>
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title="Adres toevoegen">
        <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await api.post('/account/addresses', f); toast.show('Adres opgeslagen'); setOpen(false); refresh(); } catch (err) { toast.show((err as ApiError).message, 'error'); } setBusy(false); }}>
          <Field label="Naam van dit adres" htmlFor="l"><input id="l" className="input" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Postcode" htmlFor="p"><input id="p" className="input uppercase" value={f.postcode} onChange={(e) => setF({ ...f, postcode: e.target.value })} /></Field>
            <Field label="Huisnr." htmlFor="h"><input id="h" className="input" value={f.houseNumber} onChange={(e) => setF({ ...f, houseNumber: e.target.value.replace(/\D/g, '') })} /></Field>
            <Field label="Toev." htmlFor="a"><input id="a" className="input uppercase" value={f.addition} onChange={(e) => setF({ ...f, addition: e.target.value })} /></Field>
          </div>
          <Field label="Bezorginstructies" htmlFor="i"><input id="i" className="input" value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-vuur" checked={f.isDefault} onChange={(e) => setF({ ...f, isDefault: e.target.checked })} /> Standaardadres</label>
          <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : 'Opslaan'}</button>
        </form>
      </Modal>
    </div>
  );
}

export function AccountProfile() {
  useTitle('Mijn gegevens');
  const { me } = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const [f, setF] = useState({ name: me?.name ?? '', phone: me?.phone ?? '', birthDate: me?.birthDate ?? '', marketingConsent: !!me?.marketingConsent });
  const [pw, setPw] = useState({ current: '', password: '' });
  const [del, setDel] = useState({ open: false, password: '' });
  const [busy, setBusy] = useState<string | null>(null);
  if (!me) return null;
  const run = async (k: string, fn: () => Promise<unknown>, ok: string) => { setBusy(k); try { await fn(); toast.show(ok); qc.invalidateQueries({ queryKey: ['me'] }); } catch (e) { toast.show((e as ApiError).message, 'error'); } setBusy(null); };
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form className="card p-5 space-y-4" onSubmit={(e) => { e.preventDefault(); run('p', () => api.patch('/account', { ...f, birthDate: f.birthDate || null }), 'Gegevens opgeslagen'); }}>
        <h2 className="font-bold text-lg">Persoonlijke gegevens</h2>
        <Field label="E-mailadres" hint="Neem contact op om je e-mailadres te wijzigen."><input className="input bg-maan" value={me.email} disabled /></Field>
        <Field label="Naam" htmlFor="n"><input id="n" className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Telefoon" htmlFor="t"><input id="t" className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Geboortedatum" htmlFor="b"><input id="b" type="date" className="input" value={f.birthDate} onChange={(e) => setF({ ...f, birthDate: e.target.value })} /></Field>
        </div>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4 accent-vuur" checked={f.marketingConsent} onChange={(e) => setF({ ...f, marketingConsent: e.target.checked })} /> Ik wil aanbiedingen en nieuws per e-mail ontvangen</label>
        <button className="btn-primary" disabled={busy === 'p'}>{busy === 'p' ? <Spinner /> : 'Opslaan'}</button>
      </form>
      <div className="space-y-6">
        <section className="card p-5">
          <h2 className="font-bold text-lg">Weergave</h2>
          <p className="text-sm text-grijs mt-0.5 mb-4">Je keuze wordt bewaard in je account en geldt op al je apparaten.</p>
          <ThemeChoice />
        </section>
        <form className="card p-5 space-y-4" onSubmit={(e) => { e.preventDefault(); run('w', () => api.post('/account/password', pw), 'Wachtwoord gewijzigd').then(() => setPw({ current: '', password: '' })); }}>
          <h2 className="font-bold text-lg">Wachtwoord wijzigen</h2>
          <Field label="Huidig wachtwoord" htmlFor="c"><input id="c" type="password" className="input" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
          <Field label="Nieuw wachtwoord" hint="Minimaal 8 tekens" htmlFor="np"><input id="np" type="password" className="input" autoComplete="new-password" value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })} /></Field>
          <button className="btn-dark" disabled={busy === 'w' || !pw.current || pw.password.length < 8}>Wijzigen</button>
        </form>
        <div className="card p-5">
          <h2 className="font-bold text-lg">Privacy</h2>
          <p className="text-sm text-grijs mt-1">Download al je gegevens, of verwijder je account. Bestellingen bewaren we geanonimiseerd zolang de wet dat verplicht (fiscale bewaarplicht, 7 jaar).</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className="btn-ghost btn-sm" onClick={() => downloadJson('/account/export', 'nachtdraken-mijn-gegevens.json').catch((e) => toast.show((e as ApiError).message, 'error'))}>Mijn gegevens downloaden</button>
            {me.role === 'customer' && <button className="btn-ghost btn-sm text-rood" onClick={() => setDel({ open: true, password: '' })}>Account verwijderen</button>}
          </div>
        </div>
      </div>
      <Modal open={del.open} onClose={() => setDel({ open: false, password: '' })} title="Account verwijderen">
        <p className="text-sm">Je account, adressen en spaarpunten worden definitief verwijderd. Dit kan niet ongedaan worden gemaakt.</p>
        <Field label="Bevestig met je wachtwoord" htmlFor="dp"><input id="dp" type="password" className="input mt-2" value={del.password} onChange={(e) => setDel({ ...del, password: e.target.value })} /></Field>
        <button className="btn-danger w-full mt-4" disabled={!del.password || busy === 'd'} onClick={async () => { setBusy('d'); try { await api.del('/account', { password: del.password }); qc.clear(); nav('/'); toast.show('Je account is verwijderd.'); } catch (e) { toast.show((e as ApiError).message, 'error'); setBusy(null); } }}>Definitief verwijderen</button>
      </Modal>
    </div>
  );
}
