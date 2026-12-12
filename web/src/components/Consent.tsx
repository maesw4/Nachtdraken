// Cookie/analytics consent (AVG + Telecommunicatiewet art. 11.7a): analytics only after an explicit "Accepteren".
// Declining is as easy as accepting, and the choice can be changed any time via "Cookie-instellingen" in the footer.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Analytics } from '@vercel/analytics/react';
import { getConsent, setConsent, start, track } from '../lib/analytics';

const subscribe = (cb: () => void) => { window.addEventListener('nd-consent', cb); window.addEventListener('storage', cb); return () => { window.removeEventListener('nd-consent', cb); window.removeEventListener('storage', cb); }; };
const snapshot = () => localStorage.getItem('nd_consent') ?? '';
export function useConsent() {
  useSyncExternalStore(subscribe, snapshot, () => '');
  return getConsent();
}

export const openConsent = () => window.dispatchEvent(new Event('nd-consent-open'));

/** Mounted once in the site layout: page-view tracking, Vercel Analytics and the banner. */
export function AnalyticsAndConsent() {
  const consent = useConsent();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const allowed = consent?.analytics === true;

  useEffect(() => { if (allowed) start(); }, [allowed]);
  useEffect(() => { if (allowed) track.page(loc.pathname); }, [allowed, loc.pathname]);
  useEffect(() => {
    const h = () => setOpen(true);
    window.addEventListener('nd-consent-open', h);
    return () => window.removeEventListener('nd-consent-open', h);
  }, []);

  const show = open || !consent;
  return (
    <>
      {/* Vercel Web Analytics: cookieless page views, only loaded after consent. Beheer pages are not sent. */}
      {allowed && <Analytics beforeSend={(e) => (new URL(e.url).pathname.startsWith('/beheer') ? null : e)} />}
      {show && (
        <div role="dialog" aria-modal="false" aria-labelledby="consent-title"
          className="fixed z-[90] inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] md:bottom-5 md:left-auto md:right-5 md:max-w-md animate-slide-up">
          <div className="card p-5 shadow-[var(--shadow-pop)]">
            <h2 id="consent-title" className="font-bold text-[17px]">Mogen we anoniem meten?</h2>
            <p className="mt-1.5 text-sm text-grijs leading-relaxed">
              We willen graag zien welke pagina’s en producten bezocht worden, zodat we de winkel kunnen verbeteren. We gebruiken daarvoor geen
              naam, e-mailadres of IP-adres en delen niets met adverteerders. <Link to="/cookies" className="underline text-inkt">Meer info</Link>
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button className="btn-ghost h-11 justify-center" onClick={() => { setConsent(false); setOpen(false); }}>Alleen noodzakelijk</button>
              <button className="btn-primary h-11 justify-center" onClick={() => { setConsent(true); setOpen(false); }}>Accepteren</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
