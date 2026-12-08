import { useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { euro, fromCents, toCents, dateTime } from '../lib/format';
import { useToast } from '../lib/store';
import { Field, Icon, Modal, PageLoader, ProductImage, Spinner } from '../components/ui';

export function PageHead({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 mb-6">
      <div><h1 className="text-2xl sm:text-3xl font-extrabold">{title}</h1>{sub && <p className="text-grijs mt-0.5 text-sm">{sub}</p>}</div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export const ORDER_STATUS: Record<string, { l: string; c: string }> = {
  awaiting_payment: { l: 'Wacht op betaling', c: 'bg-gloed-soft text-gloed-inkt' },
  new: { l: 'Nieuw', c: 'bg-vuur text-white' },
  preparing: { l: 'In voorbereiding', c: 'bg-blauw-soft text-blauw-inkt' },
  ready: { l: 'Klaar voor bezorging', c: 'bg-[#cffafe] text-[#155e75] dark:bg-[#0f2b31] dark:text-[#67e8f9]' },
  out_for_delivery: { l: 'Onderweg', c: 'bg-nacht text-white ring-1 ring-white/15' },
  delivered: { l: 'Bezorgd', c: 'bg-groen-soft text-groen' },
  cancelled: { l: 'Geannuleerd', c: 'bg-tegel text-grijs' },
  payment_failed: { l: 'Betaling mislukt', c: 'bg-rood-soft text-rood' },
};
export const PAY_STATUS: Record<string, string> = {
  open: 'Open', paid: 'Betaald', failed: 'Mislukt', expired: 'Verlopen', canceled: 'Geannuleerd', refunded: 'Terugbetaald', partially_refunded: 'Deels terugbetaald',
};
export const StatusBadge = ({ s }: { s: string }) => <span className={`badge ${ORDER_STATUS[s]?.c ?? 'bg-tegel'}`}>{ORDER_STATUS[s]?.l ?? s}</span>;

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
      <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className={`relative h-6 w-11 rounded-full transition ${checked ? 'bg-groen' : 'bg-lijn'}`}>
        <span className={`absolute top-0.5 size-5 rounded-full bg-[#fff] shadow transition ${checked ? 'left-[22px]' : 'left-0.5'}`} />
      </button>
      {label && <span className="text-sm font-medium">{label}</span>}
    </label>
  );
}

export function MoneyInput({ value, onChange, id, allowEmpty = false }: { value: number | null; onChange: (c: number | null) => void; id?: string; allowEmpty?: boolean }) {
  const [txt, setTxt] = useState(fromCents(value));
  return (
    <div className="relative">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-grijs">€</span>
      <input id={id} className="input input-sm pl-7 tabular-nums" inputMode="decimal" value={txt} placeholder={allowEmpty ? 'geen' : '0,00'}
        onChange={(e) => { setTxt(e.target.value); const c = toCents(e.target.value); if (e.target.value.trim() === '' && allowEmpty) onChange(null); else if (!Number.isNaN(c)) onChange(c); }}
        onBlur={() => setTxt(fromCents(value))} />
    </div>
  );
}

export const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

interface UploadInfo { width: number; height: number; hasAlpha: boolean }

/**
 * Image picker for the beheerpaneel. Uploading only stores the file and sets the form value;
 * the shop shows it once the surrounding form is saved ("Opslaan"), so the preview is a real preview.
 */
export function ImageUpload({ value, onChange, kind = 'products', pending = false }: {
  value: string | null; onChange: (url: string | null, info?: UploadInfo) => void; kind?: string; pending?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [info, setInfo] = useState<UploadInfo | null>(null);
  const toast = useToast();
  const upload = async (file: File) => {
    if (!/^image\/(jpeg|png|webp|avif)$/.test(file.type)) { toast.show('Alleen JPG, PNG, WebP of AVIF-afbeeldingen zijn toegestaan.', 'error'); return; }
    if (file.size > 10 * 1024 * 1024) { toast.show('De afbeelding mag maximaal 10 MB zijn.', 'error'); return; }
    setBusy(true);
    const fd = new FormData(); fd.append('file', file); fd.append('kind', kind);
    try {
      const r = await api.post<{ url: string } & UploadInfo>('/admin/uploads', fd);
      setInfo({ width: r.width, height: r.height, hasAlpha: r.hasAlpha });
      onChange(r.url, r);
      toast.show('Afbeelding geüpload — klik op Opslaan om te publiceren');
    } catch (e) { toast.show((e as ApiError).message, 'error'); }
    setBusy(false);
  };
  const product = kind === 'products';
  const lowRes = info && Math.max(info.width, info.height) < 600;
  return (
    <div className="space-y-3">
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files?.[0]; if (f) upload(f); }}
        className={`rounded-2xl border-2 border-dashed p-2 transition ${drag ? 'border-vuur bg-vuur-soft' : 'border-lijn'}`}>
        {value ? (
          product ? (
            <div className="grid grid-cols-2 gap-2">
              {(['dark', 'light'] as const).map((t) => (
                <figure key={t} className={`${t} rounded-xl bg-maan p-1.5`}>
                  <ProductImage src={value} alt="" lazy={false} className="rounded-lg" />
                  <figcaption className="mt-1 text-center text-[11px] text-grijs">{t === 'dark' ? 'Donker thema' : 'Licht thema'}</figcaption>
                </figure>
              ))}
            </div>
          ) : <img src={value} alt="" className="w-full rounded-xl bg-tegel object-cover aspect-video" />
        ) : (
          <button type="button" onClick={() => ref.current?.click()} className="flex w-full flex-col items-center gap-2 rounded-xl py-8 text-sm text-grijs hover:text-inkt">
            {busy ? <Spinner /> : <Icon.Upload />}<span><strong>Sleep een foto hierheen</strong> of klik om te kiezen</span>
          </button>
        )}
      </div>
      <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp,image/avif" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => ref.current?.click()}>{busy ? <Spinner className="size-4" /> : value ? 'Vervangen' : 'Uploaden'}</button>
        {value && <button type="button" className="btn-ghost btn-sm text-rood" disabled={busy} onClick={() => { setInfo(null); onChange(null); }}>Verwijderen</button>}
        {pending && <span className="badge bg-gloed-soft text-gloed-inkt">Nog niet opgeslagen</span>}
      </div>
      {lowRes && <p className="text-xs text-vuur">Deze foto is klein ({info!.width}×{info!.height}px). Gebruik liever minimaal 800 px voor een scherpe weergave.</p>}
      {product && info && !info.hasAlpha && <p className="text-xs text-grijs">Tip: deze foto heeft geen transparante achtergrond. Controleer in de voorbeelden hierboven of hij ook in het donkere thema goed oogt.</p>}
      <p className="text-[11px] text-grijs">{product ? 'Vierkante, vrijstaande packshot (PNG of WebP met transparante achtergrond) werkt het best. Witte randen worden automatisch weggesneden. ' : ''}JPG, PNG, WebP of AVIF, max 10 MB.</p>
    </div>
  );
}

/** Mutation with toast + cache invalidation. */
export function useAction<T = any>(fn: (v: T) => Promise<any>, opts: { ok?: string; invalidate?: string[][]; onSuccess?: (r: any) => void } = {}) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => { if (opts.ok) toast.show(opts.ok); opts.invalidate?.forEach((k) => qc.invalidateQueries({ queryKey: k })); opts.onSuccess?.(r); },
    onError: (e) => toast.show((e as ApiError).message, 'error'),
  });
}

export function Stat({ label, value, sub, accent = false }: { label: string; value: ReactNode; sub?: ReactNode; accent?: boolean }) {
  return (
    <div className={`rounded-2xl p-4 ${accent ? 'bg-nacht text-white' : 'bg-kaart shadow-[var(--shadow-card)]'}`}>
      <p className={`text-xs font-semibold uppercase tracking-wide ${accent ? 'text-white/60' : 'text-grijs'}`}>{label}</p>
      <p className="mt-1 text-2xl font-extrabold tabular-nums">{value}</p>
      {sub && <p className={`text-xs mt-0.5 ${accent ? 'text-white/60' : 'text-grijs'}`}>{sub}</p>}
    </div>
  );
}

// ───────── Generic CRUD editor for simple resources ─────────
export type FieldDef = {
  key: string; label: string; type: 'text' | 'textarea' | 'number' | 'money' | 'select' | 'bool' | 'datetime' | 'image';
  options?: { v: string; l: string }[]; hint?: string; col?: (row: any) => ReactNode; inTable?: boolean; default?: any; db: string; required?: boolean;
};

export function CrudEditor({ resource, title, fields, rowTitle, empty, adminOnly = true, isAdmin = true, idKey = 'id' }: {
  resource: string; title: string; fields: FieldDef[]; rowTitle: (r: any) => string; empty: string; adminOnly?: boolean; isAdmin?: boolean; idKey?: string;
}) {
  const { data, isLoading } = useQuery({ queryKey: ['admin', resource], queryFn: () => api.get<{ items: any[] }>(`/admin/${resource}`) });
  const [edit, setEdit] = useState<any | null>(null);
  const canEdit = !adminOnly || isAdmin;
  const save = useAction((v: any) => (edit?.[idKey] && !edit.__new ? api.put(`/admin/${resource}/${edit[idKey]}`, v) : api.post(`/admin/${resource}`, v)),
    { ok: 'Opgeslagen', invalidate: [['admin', resource], ['config'], ['home']], onSuccess: () => setEdit(null) });
  const del = useAction((id: string) => api.del(`/admin/${resource}/${id}`), { ok: 'Verwijderd', invalidate: [['admin', resource], ['config'], ['home']] });
  const toForm = (row: any | null) => Object.fromEntries(fields.map((f) => [f.key, row ? row[f.db] : f.default ?? (f.type === 'bool' ? false : f.type === 'number' || f.type === 'money' ? 0 : f.type === 'datetime' || f.type === 'image' ? null : '')]));
  const [form, setForm] = useState<any>({});
  const open = (row: any | null) => { setEdit(row ?? { __new: true }); setForm(toForm(row)); };
  const tableFields = fields.filter((f) => f.inTable !== false);

  return (
    <section className="card p-5">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-bold">{title}</h2>
        {canEdit && <button className="btn-primary btn-sm" onClick={() => open(null)}><Icon.Plus size={16} /> Toevoegen</button>}
      </div>
      {isLoading ? <PageLoader /> : !data?.items.length ? <p className="text-sm text-grijs">{empty}</p> : (
        <div className="overflow-x-auto -mx-5">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-grijs border-b border-lijn">{tableFields.map((f) => <th key={f.key} className="px-5 py-2 font-semibold whitespace-nowrap">{f.label}</th>)}<th className="px-5" /></tr></thead>
            <tbody className="divide-y divide-lijn">
              {data.items.map((r) => (
                <tr key={r[idKey]} className="hover:bg-maan">
                  {tableFields.map((f) => (
                    <td key={f.key} className="px-5 py-3 align-top">
                      {f.col ? f.col(r) : f.type === 'bool' ? (r[f.db] ? '✓' : '—') : f.type === 'money' ? euro(r[f.db]) : f.type === 'datetime' ? (r[f.db] ? dateTime(r[f.db]) : '—')
                        : f.type === 'select' ? f.options?.find((o) => o.v === r[f.db])?.l ?? r[f.db] : f.type === 'image' ? (r[f.db] ? <img src={r[f.db]} className="size-10 rounded object-cover" alt="" /> : '—') : <span className="line-clamp-2">{String(r[f.db] ?? '')}</span>}
                    </td>
                  ))}
                  <td className="px-5 py-3 text-right whitespace-nowrap">
                    {canEdit && <>
                      <button className="btn-ghost btn-sm h-8" onClick={() => open(r)}>Bewerken</button>
                      <button className="ml-1 inline-grid size-8 place-items-center rounded-full text-rood hover:bg-rood-soft" aria-label="Verwijderen" onClick={() => confirm(`"${rowTitle(r)}" verwijderen?`) && del.mutate(r[idKey])}><Icon.Trash size={16} /></button>
                    </>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.__new ? `${title}: nieuw` : `${title}: bewerken`}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(form); }}>
          {fields.map((f) => (
            <Field key={f.key} label={f.label} hint={f.hint} htmlFor={`f-${f.key}`}>
              {f.type === 'textarea' ? <textarea id={`f-${f.key}`} className="input" rows={4} value={form[f.key] ?? ''} required={f.required} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
                : f.type === 'number' ? <input id={`f-${f.key}`} type="number" className="input input-sm" value={form[f.key] ?? ''} onChange={(e) => setForm({ ...form, [f.key]: e.target.value === '' ? null : Number(e.target.value) })} />
                : f.type === 'money' ? <MoneyInput id={`f-${f.key}`} value={form[f.key]} onChange={(c) => setForm({ ...form, [f.key]: c })} />
                : f.type === 'select' ? <select id={`f-${f.key}`} className="input input-sm" value={form[f.key] ?? ''} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}>{f.options!.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}</select>
                : f.type === 'bool' ? <div><Toggle checked={!!form[f.key]} onChange={(v) => setForm({ ...form, [f.key]: v })} /></div>
                : f.type === 'datetime' ? <input id={`f-${f.key}`} type="datetime-local" className="input input-sm" value={toLocalInput(form[f.key])} onChange={(e) => setForm({ ...form, [f.key]: fromLocalInput(e.target.value) })} />
                : f.type === 'image' ? <ImageUpload kind="banners" value={form[f.key]} onChange={(u) => setForm({ ...form, [f.key]: u })} />
                : <input id={`f-${f.key}`} className="input input-sm" value={form[f.key] ?? ''} required={f.required} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />}
            </Field>
          ))}
          <button className="btn-primary w-full" disabled={save.isPending}>{save.isPending ? <Spinner /> : 'Opslaan'}</button>
        </form>
      </Modal>
    </section>
  );
}
