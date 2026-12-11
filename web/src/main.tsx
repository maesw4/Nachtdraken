import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './index.css';
import { LocationProvider, ToastProvider } from './lib/store';
import { ThemeProvider } from './lib/theme';
import { SiteLayout } from './components/Layout';
import { PageLoader } from './components/ui';
import Home from './pages/Home';
import Shop from './pages/Shop';
import Collection from './pages/Collection';
import SearchPage from './pages/Search';
import ProductPage from './pages/ProductPage';
import Cart from './pages/Cart';
import Checkout from './pages/Checkout';
import OrderStatus from './pages/OrderStatus';
import TestPayment from './pages/TestPayment';
import { Forgot, Login, Register, Reset, Verify } from './pages/Auth';
import { AccountAddresses, AccountLayout, AccountOrderDetail, AccountOrders, AccountOverview, AccountPoints, AccountProfile } from './pages/account/Account';
import { DeliveryPage, HelpPage, LoyaltyPage, NotFound, Unsubscribe } from './pages/Info';
import { AlcoholPage, Cookies, ImageCredits, Privacy, Terms } from './pages/Legal';

const Admin = lazy(() => import('./admin/Admin'));

const qc = new QueryClient({
  defaultOptions: { queries: { retry: (n, e: any) => n < 2 && !(e?.status >= 400 && e?.status < 500), refetchOnWindowFocus: true } },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <LocationProvider>
          <BrowserRouter>
            <ThemeProvider>
            <Routes>
              <Route path="/beheer/*" element={<Suspense fallback={<PageLoader />}><Admin /></Suspense>} />
              <Route path="/testbetaling/:id" element={<TestPayment />} />
              <Route element={<SiteLayout />}>
                <Route index element={<Home />} />
                <Route path="winkel" element={<Shop />} />
                <Route path="winkel/:category" element={<Shop />} />
                <Route path="aanbiedingen" element={<Shop dealsOnly />} />
                <Route path="collectie/:slug" element={<Collection />} />
                <Route path="zoeken" element={<SearchPage />} />
                <Route path="product/:slug" element={<ProductPage />} />
                <Route path="mandje" element={<Cart />} />
                <Route path="afrekenen" element={<Checkout />} />
                <Route path="bestelling/:number" element={<OrderStatus />} />
                <Route path="inloggen" element={<Login />} />
                <Route path="registreren" element={<Register />} />
                <Route path="wachtwoord-vergeten" element={<Forgot />} />
                <Route path="wachtwoord-herstellen" element={<Reset />} />
                <Route path="account/verifieren" element={<Verify />} />
                <Route path="account" element={<AccountLayout />}>
                  <Route index element={<AccountOverview />} />
                  <Route path="bestellingen" element={<AccountOrders />} />
                  <Route path="bestellingen/:number" element={<AccountOrderDetail />} />
                  <Route path="punten" element={<AccountPoints />} />
                  <Route path="adressen" element={<AccountAddresses />} />
                  <Route path="gegevens" element={<AccountProfile />} />
                </Route>
                <Route path="spaarpunten" element={<LoyaltyPage />} />
                <Route path="bezorging" element={<DeliveryPage />} />
                <Route path="hulp" element={<HelpPage />} />
                <Route path="uitschrijven" element={<Unsubscribe />} />
                <Route path="privacy" element={<Privacy />} />
                <Route path="cookies" element={<Cookies />} />
                <Route path="voorwaarden" element={<Terms />} />
                <Route path="alcohol" element={<AlcoholPage />} />
                <Route path="beeldverantwoording" element={<ImageCredits />} />
                <Route path="*" element={<NotFound />} />
              </Route>
            </Routes>
            </ThemeProvider>
          </BrowserRouter>
        </LocationProvider>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
