import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { euro } from '../lib/format';
import { useConfig, useMe, useToast } from '../lib/store';
import type { CartResponse, Totals } from '../lib/types';
import { Icon, Spinner } from './ui';

export function FreeDeliveryBar({ t }: { t: Totals }) {
  if (!t.freeDeliveryFromCents) return null;
  const pct = Math.min(100, Math.round((t.itemsTotalCents / t.freeDeliveryFromCents) * 100));
  return (
    <div className="rounded-2xl bg-kaart p-4 border border-lijn">
      <p className="text-sm font-semibold">{t.amountToFreeDeliveryCents > 0 ? <>Nog <span className="text-vuur">{euro(t.amountToFreeDeliveryCents)}</span> tot gratis bezorging</> : <>🎉 Je bestelling wordt gratis bezorgd!</>}</p>
      <div className="mt-2 h-2 rounded-full bg-tegel overflow-hidden" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-groen transition-all" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function CodeAndReward({ data, compact = false }: { data: CartResponse; compact?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { me } = useMe();
  const { data: cfg } = useConfig();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const t = data.totals;
  const apply = async (fn: () => Promise<CartResponse>, ok: string) => {
    setBusy(true);
    try { qc.setQueryData(['cart'], await fn()); toast.show(ok); setCode(''); }
    catch (e) { toast.show((e as ApiError).message, 'error'); }
    finally { setBusy(false); }
  };
  const applyCode = () => { if (code.trim()) apply(() => api.put('/cart/code', { code: code.trim() }), 'Kortingscode toegepast'); };

  const balance = me?.pointsBalance ?? 0;
  return (
    <div className={`space-y-4 ${compact ? '' : 'card p-5'}`}>
      <div>
        <p className="label">Kortingscode</p>
        {t.code ? (
          <div className="flex items-center justify-between rounded-xl bg-groen-soft px-4 py-3">
            <span className="text-sm"><strong>{t.code.code}</strong>{t.code.description ? ` — ${t.code.description}` : ''}</span>
            <button type="button" className="text-sm font-semibold underline" onClick={() => apply(() => api.put('/cart/code', { code: null }), 'Kortingscode verwijderd')}>Verwijder</button>
          </div>
        ) : (
          // Geen <form>: dit blok staat ook binnen het afrekenformulier (geneste forms zijn ongeldig).
          <div className="flex gap-2">
            <input className="input input-sm h-11 uppercase" placeholder="Bijv. WELKOM10" value={code} onChange={(e) => setCode(e.target.value)} aria-label="Kortingscode"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyCode(); } }} />
            <button type="button" className="btn-dark h-11" disabled={busy || !code.trim()} onClick={applyCode}>{busy ? <Spinner /> : 'Toepassen'}</button>
          </div>
        )}
      </div>
      {cfg?.loyalty.enabled && (
        <div>
          <p className="label">Spaarpunten inwisselen</p>
          {!me ? (
            <p className="text-sm text-grijs">Log in om je spaarpunten te gebruiken. <a href="/inloggen?terug=/mandje" className="font-semibold text-inkt underline">Inloggen</a></p>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-grijs">Je hebt <strong className="text-inkt">{balance} punten</strong>.</p>
              <div className="grid gap-2">
                {cfg.loyalty.rewards.map((r) => {
                  const selected = t.reward?.id === r.id;
                  const can = balance >= r.points_cost;
                  return (
                    <button type="button" key={r.id} disabled={busy || (!can && !selected)} onClick={() => apply(() => api.put('/cart/reward', { rewardId: selected ? null : r.id }), selected ? 'Beloning verwijderd' : 'Beloning toegepast')}
                      className={`flex items-center justify-between rounded-xl border px-4 py-3 text-left text-sm transition ${selected ? 'border-groen bg-groen-soft' : can ? 'border-lijn bg-kaart hover:border-inkt' : 'border-lijn bg-maan opacity-60'}`}>
                      <span><strong>{r.name}</strong> <span className="text-grijs">· {r.points_cost} punten</span></span>
                      {selected ? <Icon.Check size={18} className="text-groen" /> : !can ? <span className="text-xs">nog {r.points_cost - balance} nodig</span> : <span className="text-xs font-semibold">Gebruik</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function TotalsTable({ t, feeKnown = true }: { t: Totals; feeKnown?: boolean }) {
  const { data: cfg } = useConfig();
  const Row = ({ l, v, cls = '' }: { l: string; v: string; cls?: string }) => <div className={`flex justify-between gap-4 ${cls}`}><dt>{l}</dt><dd className="tabular-nums">{v}</dd></div>;
  return (
    <dl className="space-y-2 text-[15px]">
      <Row l="Producten" v={euro(t.originalItemsTotalCents)} />
      {t.productSavingsCents > 0 && <Row l="Aanbiedingen" v={`− ${euro(t.productSavingsCents)}`} cls="text-groen font-medium" />}
      {t.codeDiscountCents > 0 && <Row l={`Kortingscode ${t.code?.code ?? ''}`} v={`− ${euro(t.codeDiscountCents)}`} cls="text-groen font-medium" />}
      {t.rewardDiscountCents > 0 && <Row l={`Spaarpunten (${t.reward?.pointsCost} pt)`} v={`− ${euro(t.rewardDiscountCents)}`} cls="text-groen font-medium" />}
      {t.depositTotalCents > 0 && <Row l="Statiegeld" v={euro(t.depositTotalCents)} />}
      <Row l="Bezorgkosten" v={t.deliveryFeeCents === 0 && t.lines.length ? 'Gratis' : feeKnown ? euro(t.deliveryFeeCents) : `vanaf ${euro(t.deliveryFeeCents)}`} />
      <div className="border-t border-lijn pt-3 mt-3 flex justify-between gap-4 text-lg font-extrabold"><dt>Totaal</dt><dd className="tabular-nums">{euro(t.totalCents)}</dd></div>
      <p className="text-xs text-grijs">Incl. btw{feeKnown ? '' : ' · bezorgkosten hangen af van je adres'}</p>
      {cfg?.loyalty.enabled && t.pointsToEarn > 0 && <p className="mt-2 rounded-xl bg-gloed-soft px-3 py-2 text-sm font-medium">🐉 Je spaart <strong>{t.pointsToEarn} punten</strong> met deze bestelling</p>}
    </dl>
  );
}
