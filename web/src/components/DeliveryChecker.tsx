import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { euro, formatPostcode, isPostcode } from '../lib/format';
import { useLocation2 } from '../lib/store';
import type { Coverage } from '../lib/types';
import { Icon, Spinner } from './ui';

export function DeliveryChecker({ dark = false, onResult, buttonLabel = 'Check bezorging', stacked = false }: { dark?: boolean; onResult?: (c: Coverage) => void; buttonLabel?: string; stacked?: boolean }) {
  const { loc, setLoc } = useLocation2();
  const [postcode, setPostcode] = useState('');
  const [houseNumber, setHouseNumber] = useState('');
  const [busy, setBusy] = useState<'pc' | 'geo' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const done = (c: Coverage) => { setLoc(c.found ? c : null); onResult?.(c); if (!c.found) setError(c.message); };

  async function check(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!isPostcode(postcode)) return setError('Vul een geldige postcode in, bijvoorbeeld 1012 AB.');
    setBusy('pc');
    try { done(await api.post<Coverage>('/delivery/check', { postcode, houseNumber: houseNumber || undefined })); }
    catch (err) { setError((err as ApiError).message); }
    finally { setBusy(null); }
  }

  function useMyLocation() {
    setError(null);
    if (!navigator.geolocation) return setError('Je browser ondersteunt geen locatiebepaling. Vul je postcode in.');
    setBusy('geo');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try { done(await api.post<Coverage>('/delivery/check', { lat: pos.coords.latitude, lng: pos.coords.longitude })); }
        catch (err) { setError((err as ApiError).message); }
        finally { setBusy(null); }
      },
      () => { setBusy(null); setError('We mogen je locatie niet gebruiken. Vul je postcode in.'); },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
    );
  }

  if (loc?.found) {
    const a = loc.address;
    return (
      <div className={`rounded-2xl p-4 ${dark ? 'bg-white/10 text-white' : 'bg-kaart border border-lijn'}`}>
        {loc.deliverable ? (
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-groen text-white"><Icon.Check size={18} /></span>
            <div className="flex-1">
              <p className="font-bold">We bezorgen bij jou! Binnen ±{loc.zone?.eta_minutes} min.</p>
              <p className={`text-sm ${dark ? 'text-white/70' : 'text-grijs'}`}>
                {a?.street ? `${a.street} ${a.houseNumber ?? ''}${a.addition ? '-' + a.addition : ''}, ` : `${formatPostcode(a?.postcode ?? '')} `}{a?.city} · bezorging {euro(loc.zone?.fee_cents ?? 0)} · minimaal {euro(loc.zone?.min_order_cents ?? 0)}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link to="/winkel" className="btn-primary btn-sm">Bestel nu</Link>
                <button className={dark ? 'btn-light btn-sm' : 'btn-ghost btn-sm'} onClick={() => setLoc(null)}>Ander adres</button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-rood text-white"><Icon.X size={18} /></span>
            <div className="flex-1">
              <p className="font-bold">Helaas, op {formatPostcode(a?.postcode ?? '')} {a?.city ? `in ${a.city}` : ''} bezorgen we (nog) niet.</p>
              <p className={`text-sm ${dark ? 'text-white/70' : 'text-grijs'}`}>{loc.message}</p>
              <button className={`${dark ? 'btn-light' : 'btn-ghost'} btn-sm mt-3`} onClick={() => setLoc(null)}>Ander adres proberen</button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={check} className={`rounded-2xl p-2 ${dark ? 'bg-kaart' : 'bg-kaart border border-lijn'} shadow-[var(--shadow-card)]`}>
      <div className={`flex flex-col gap-2 ${stacked ? '' : 'sm:flex-row'}`}>
        <div className="flex flex-1 gap-2">
          <label className="flex flex-1 items-center gap-2 rounded-xl bg-maan px-3">
            <Icon.Pin className="text-grijs shrink-0" size={18} />
            <span className="sr-only">Postcode</span>
            <input className="h-12 w-full bg-transparent outline-none text-inkt placeholder:text-grijs/70 uppercase" placeholder="Postcode" value={postcode} maxLength={7}
              onChange={(e) => setPostcode(e.target.value)} autoComplete="postal-code" inputMode="text" />
          </label>
          <label className="w-24 rounded-xl bg-maan px-3 flex items-center">
            <span className="sr-only">Huisnummer (optioneel)</span>
            <input className="h-12 w-full bg-transparent outline-none text-inkt placeholder:text-grijs/70" placeholder="Nr." value={houseNumber} maxLength={5}
              onChange={(e) => setHouseNumber(e.target.value.replace(/\D/g, ''))} inputMode="numeric" />
          </label>
        </div>
        <button className="btn-primary h-12" disabled={!!busy}>{busy === 'pc' ? <Spinner /> : buttonLabel}</button>
      </div>
      <div className="flex items-center justify-between gap-3 px-2 pt-2 pb-1">
        <button type="button" onClick={useMyLocation} className="inline-flex items-center gap-1.5 text-sm font-semibold text-inkt hover:text-vuur" disabled={!!busy}>
          {busy === 'geo' ? <Spinner className="size-4" /> : <Icon.Locate size={16} />} Gebruik mijn locatie
        </button>
        {error && <p className="text-sm font-medium text-rood text-right" role="alert">{error}</p>}
      </div>
    </form>
  );
}
