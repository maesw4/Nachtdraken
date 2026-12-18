import { ThemeToggle } from '../lib/theme';
import { useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useLogout, useMe } from '../lib/store';
import { DragonIcon, Icon, Logo, PageLoader } from '../components/ui';
import Dashboard from './Dashboard';
import { OrderDetail, Orders } from './Orders';
import { Categories, ProductEdit, Products } from './Products';
import { CustomerDetail, Customers } from './Customers';
import { Emails, Loyalty, Promotions } from './Marketing';
import { DeliverySettings, SiteContent, StoreSettings, Staff } from './Settings';
import { Support, SupportDetail } from './Support';
import HomepageAdmin from './Homepage';
import { Analytics } from './Analytics';

export default function Admin() {
  const { me, loading } = useMe();
  const logout = useLogout();
  const loc = useLocation();
  const [nav, setNav] = useState(false);
  useEffect(() => { document.title = 'Beheerpaneel · Nachtdraken'; setNav(false); }, [loc.pathname]);
  // Badge counts in the sidebar
  const counts = useQuery({
    queryKey: ['admin', 'counts'], enabled: !!me && me.role !== 'customer', refetchInterval: 30_000,
    queryFn: async () => {
      const [o, t] = await Promise.all([api.get<any>('/admin/orders?status=new&limit=1'), api.get<any>('/admin/support?status=open')]);
      return { newOrders: o.total as number, openTickets: t.tickets.length as number };
    },
  });
  if (loading) return <PageLoader />;
  if (!me) return <Navigate to={`/inloggen?terug=${encodeURIComponent(loc.pathname)}`} replace />;
  if (me.role === 'customer') return (
    <div className="min-h-dvh grid place-items-center p-6 text-center"><div><h1 className="text-2xl font-bold">Geen toegang</h1><p className="text-grijs mt-1">Het beheerpaneel is alleen voor medewerkers.</p><Link to="/" className="btn-dark mt-4">Naar de winkel</Link></div></div>
  );
  const isAdmin = me.role === 'admin';
  const items = [
    { to: '/beheer', l: 'Dashboard', i: <Icon.Sparkle size={18} />, end: true },
    ...(isAdmin ? [{ to: '/beheer/analytics', l: 'Website Analytics', i: <Icon.Bolt size={18} /> }] : []),
    { to: '/beheer/bestellingen', l: 'Bestellingen', i: <Icon.Truck size={18} />, n: counts.data?.newOrders },
    { to: '/beheer/producten', l: 'Producten', i: <Icon.Cart size={18} /> },
    { to: '/beheer/categorieen', l: 'Categorieën', i: <Icon.Menu size={18} /> },
    { to: '/beheer/klanten', l: 'Klanten (CRM)', i: <Icon.User size={18} /> },
    { to: '/beheer/klantenservice', l: 'Klantenservice', i: <Icon.Chat size={18} />, n: counts.data?.openTickets },
    { to: '/beheer/promoties', l: 'Promoties', i: <Icon.Gift size={18} /> },
    { to: '/beheer/spaarpunten', l: 'Spaarpunten', i: <Icon.Star size={18} /> },
    { to: '/beheer/emails', l: 'E-mailbeheer', i: <Icon.Mail size={18} /> },
    { to: '/beheer/bezorging', l: 'Bezorging', i: <Icon.Pin size={18} /> },
    { to: '/beheer/homepage', l: 'Homepage', i: <Icon.Sparkle size={18} /> },
    { to: '/beheer/website', l: 'Website-inhoud', i: <Icon.Edit size={18} /> },
    { to: '/beheer/instellingen', l: 'Instellingen', i: <Icon.Shield size={18} /> },
    ...(isAdmin ? [{ to: '/beheer/medewerkers', l: 'Medewerkers & log', i: <Icon.User size={18} /> }] : []),
  ];
  return (
    <div className="min-h-dvh bg-maan lg:grid lg:grid-cols-[250px_1fr]">
      <aside className={`${nav ? 'fixed inset-0 z-50' : 'hidden'} lg:block lg:sticky lg:top-0 lg:h-dvh bg-nacht text-white overflow-y-auto`}>
        <div className="flex items-center justify-between p-5"><Link to="/beheer"><Logo light small /></Link><button className="lg:hidden" onClick={() => setNav(false)} aria-label="Menu sluiten"><Icon.X /></button></div>
        <p className="px-5 -mt-2 mb-3 text-xs uppercase tracking-wider text-white/50">Beheerpaneel</p>
        <nav className="px-3 space-y-0.5" aria-label="Beheermenu">
          {items.map((it) => (
            <NavLink key={it.to} to={it.to} end={it.end} className={({ isActive }) => `flex items-center gap-3 rounded-xl px-3 py-2.5 text-[15px] ${isActive ? 'bg-white/15 font-semibold' : 'text-white/75 hover:bg-white/5 hover:text-white'}`}>
              {it.i}<span className="flex-1">{it.l}</span>{!!it.n && <span className="badge bg-vuur text-white">{it.n}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="p-5 mt-4 border-t border-white/10 text-sm">
          <p className="font-semibold">{me.name}</p><p className="text-white/60">{isAdmin ? 'Beheerder' : 'Medewerker'}</p>
          <div className="mt-3 flex flex-wrap gap-2"><Link to="/" className="btn-light btn-sm">Naar winkel</Link><button className="btn-light btn-sm" onClick={logout}>Uitloggen</button></div>
          <ThemeToggle withLabel className="mt-3 h-9 bg-white/10" />
        </div>
      </aside>
      <div className="min-w-0">
        <div className="lg:hidden sticky top-0 z-30 flex items-center justify-between bg-nacht px-4 h-14 text-white">
          <button onClick={() => setNav(true)} aria-label="Menu"><Icon.Menu /></button><Link to="/beheer" className="inline-flex items-center gap-2 font-bold"><DragonIcon size={46} color="#FFFFFF" title="Nachtdraken" /> Beheer</Link><ThemeToggle className="size-10 w-10 h-10" />
        </div>
        <main className="p-4 sm:p-6 lg:p-8 max-w-[1400px]">
          <Routes>
            <Route index element={<Dashboard />} />
            <Route path="bestellingen" element={<Orders />} />
            <Route path="bestellingen/:id" element={<OrderDetail isAdmin={isAdmin} />} />
            <Route path="analytics" element={isAdmin ? <Analytics /> : <p className="card p-6">Alleen beheerders kunnen Website Analytics bekijken.</p>} />
            <Route path="producten" element={<Products isAdmin={isAdmin} />} />
            <Route path="producten/:id" element={<ProductEdit isAdmin={isAdmin} />} />
            <Route path="categorieen" element={<Categories isAdmin={isAdmin} />} />
            <Route path="klanten" element={<Customers />} />
            <Route path="klanten/:id" element={<CustomerDetail isAdmin={isAdmin} />} />
            <Route path="klantenservice" element={<Support />} />
            <Route path="klantenservice/:id" element={<SupportDetail />} />
            <Route path="promoties" element={<Promotions isAdmin={isAdmin} />} />
            <Route path="spaarpunten" element={<Loyalty isAdmin={isAdmin} />} />
            <Route path="emails" element={<Emails isAdmin={isAdmin} />} />
            <Route path="bezorging" element={<DeliverySettings isAdmin={isAdmin} />} />
            <Route path="homepage" element={<HomepageAdmin isAdmin={isAdmin} />} />
            <Route path="website" element={<SiteContent isAdmin={isAdmin} />} />
            <Route path="instellingen" element={<StoreSettings isAdmin={isAdmin} />} />
            {isAdmin && <Route path="medewerkers" element={<Staff me={me} />} />}
            <Route path="*" element={<p>Pagina niet gevonden.</p>} />
          </Routes>
        </main>
      </div>
    </div>
  );
}
