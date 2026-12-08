// Development-only payment page. The server only serves this flow when NODE_ENV is not
// production AND no MOLLIE_API_KEY is configured; in production customers go to Mollie.
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { euro } from '../lib/format';
import { ErrorBox, PageLoader, Spinner } from '../components/ui';

export default function TestPayment() {
  const { id } = useParams();
  const { data, isLoading, error } = useQuery({ queryKey: ['testpay', id], queryFn: () => api.get<any>(`/test-payments/${id}`) });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (isLoading) return <PageLoader />;
  if (error || !data) return <div className="container-x"><ErrorBox error={error} /></div>;
  const go = async (outcome: string) => {
    setBusy(outcome); setErr(null);
    try {
      const r = await api.post<{ number: string }>(`/test-payments/${id}`, { outcome });
      const token = new URLSearchParams(window.location.search).get('t');
      window.location.href = `/bestelling/${r.number}?betaald=1${token ? `&t=${token}` : ''}`;
    } catch (e) { setErr((e as ApiError).message); setBusy(null); }
  };
  return (
    <div className="min-h-dvh grid place-items-center bg-maan p-4">
      <div className="w-full max-w-md rounded-3xl bg-kaart p-6 shadow-[var(--shadow-pop)]">
        <p className="badge bg-gloed text-nacht">TESTOMGEVING — geen echte betaling</p>
        <h1 className="mt-4 text-2xl font-extrabold">Testbetaling</h1>
        <p className="text-grijs mt-1">Bestelling {data.number}</p>
        <p className="mt-6 text-4xl font-extrabold tabular-nums">{euro(data.amount_cents)}</p>
        <p className="mt-2 text-sm text-grijs">Kies de uitkomst om het volledige betaalproces (webhook, orderstatus, e-mails, punten) te testen. In productie gaat de klant naar Mollie.</p>
        {data.status !== 'open' ? <p className="mt-6 font-semibold">Deze betaling is al afgerond ({data.status}).</p> : (
          <div className="mt-6 grid gap-2">
            <button className="btn-primary h-12" disabled={!!busy} onClick={() => go('paid')}>{busy === 'paid' ? <Spinner /> : 'Betaling geslaagd'}</button>
            <button className="btn-ghost" disabled={!!busy} onClick={() => go('failed')}>Betaling mislukt</button>
            <button className="btn-ghost" disabled={!!busy} onClick={() => go('canceled')}>Geannuleerd door klant</button>
            <button className="btn-ghost" disabled={!!busy} onClick={() => go('expired')}>Verlopen</button>
          </div>
        )}
        {err && <p className="mt-3 text-rood text-sm font-medium">{err}</p>}
      </div>
    </div>
  );
}
