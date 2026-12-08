import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../lib/api';
import { dateTime, euro } from '../lib/format';
import { Field, Icon, Modal, PageLoader, Spinner } from '../components/ui';
import { CrudEditor, ORDER_STATUS, PageHead, Toggle, useAction } from './kit';
import { SEGMENTS } from './Customers';

export function useAdminSettings() {
  return useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api.get<{ settings: any; defaults: any }>('/admin/settings') });
}

/** Small form bound to one settings section. */
export function SettingsSection({ section, title, isAdmin, children, sub }: {
  section: string; title: string; isAdmin: boolean; sub?: string;
  children: (v: any, set: (patch: any) => void) => React.ReactNode;
}) {
  const { data } = useAdminSettings();
  const [v, setV] = useState<any>(null);
  useEffect(() => { if (data) setV(structuredClone(data.settings[section])); }, [data, section]);
  const save = useAction(() => api.put(`/admin/settings/${section}`, v), { ok: 'Instellingen opgeslagen', invalidate: [['admin', 'settings'], ['config'], ['home']] });
  if (!v) return <section className="card p-5"><PageLoader /></section>;
  return (
    <section className="card p-5">
      <h2 className="text-lg font-bold">{title}</h2>
      {sub && <p className="text-sm text-grijs mt-0.5">{sub}</p>}
      <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
        <fieldset disabled={!isAdmin} className="space-y-4">{children(v, (p) => setV({ ...v, ...p }))}</fieldset>
        {isAdmin ? <button className="btn-primary btn-sm" disabled={save.isPending}>{save.isPending ? <Spinner className="size-4" /> : 'Opslaan'}</button> : <p className="text-xs text-grijs">Alleen een beheerder kan dit wijzigen.</p>}
      </form>
    </section>
  );
}

const KIND = [{ v: 'percent', l: 'Percentage' }, { v: 'fixed', l: 'Vast bedrag (centen)' }, { v: 'free_delivery', l: 'Gratis bezorging' }];

export function Promotions({ isAdmin }: { isAdmin: boolean }) {
  const usage = useQuery({ queryKey: ['admin', 'discount-codes-usage'], queryFn: () => api.get<{ usage: { code_id: string; used: number }[] }>('/admin/discount-codes-usage') });
  const used = (id: string) => usage.data?.usage.find((u) => u.code_id === id)?.used ?? 0;
  return (
    <div className="space-y-4">
      <PageHead title="Promoties" sub="Kortingscodes, acties en pakketten" actions={<>
        <Link to="/beheer/producten?filter=promo" className="btn-ghost">Productacties</Link>
        <Link to="/beheer/producten/nieuw" className="btn-ghost">Nieuw pakket</Link>
      </>} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="card p-4 text-sm"><p className="font-bold">Actieprijzen per product</p><p className="text-grijs mt-1">Stel een actieprijs met start- en einddatum in bij het product. De winkel toont dan automatisch de korting en de laagste prijs van de afgelopen 30 dagen telt voor de “van”-prijs (Omnibus).</p></div>
        <div className="card p-4 text-sm"><p className="font-bold">Pakketten / bundels</p><p className="text-grijs mt-1">Een pakket is een product met de optie “Dit is een pakket”. Kies de inhoud en een voordeelprijs; de voorraad van de losse producten wordt bij bestelling bijgewerkt.</p></div>
      </div>
      <CrudEditor resource="discount-codes" title="Kortingscodes" isAdmin={isAdmin} empty="Nog geen kortingscodes." rowTitle={(r) => r.code} fields={[
        { key: 'code', db: 'code', label: 'Code', type: 'text', required: true, hint: 'Hoofdletters, cijfers, - of _' },
        { key: 'description', db: 'description', label: 'Omschrijving', type: 'text', inTable: false },
        { key: 'kind', db: 'kind', label: 'Soort', type: 'select', options: KIND, default: 'percent' },
        { key: 'value', db: 'value', label: 'Waarde', type: 'number', hint: 'Percentage (1–100) of bedrag in centen, bijv. 500 = € 5. Bij gratis bezorging: 0.', col: (r) => r.kind === 'percent' ? `${r.value}%` : r.kind === 'fixed' ? euro(r.value) : 'Gratis bezorging' },
        { key: 'minOrderCents', db: 'min_order_cents', label: 'Min. bestelbedrag', type: 'money' },
        { key: 'startsAt', db: 'starts_at', label: 'Geldig vanaf', type: 'datetime', inTable: false },
        { key: 'endsAt', db: 'ends_at', label: 'Geldig t/m', type: 'datetime' },
        { key: 'maxUses', db: 'max_uses', label: 'Max. keer totaal', type: 'number', default: null, hint: 'Leeg = onbeperkt', col: (r) => `${used(r.id)} / ${r.max_uses ?? '∞'}` },
        { key: 'maxUsesPerCustomer', db: 'max_uses_per_customer', label: 'Max. per klant', type: 'number', default: null, hint: 'Leeg = onbeperkt', inTable: false },
        { key: 'firstOrderOnly', db: 'first_order_only', label: 'Alleen eerste bestelling', type: 'bool' },
        { key: 'active', db: 'active', label: 'Actief', type: 'bool', default: true },
      ]} />
    </div>
  );
}

export function Loyalty({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div className="space-y-4">
      <PageHead title="Spaarpunten" sub="Punten per product stel je in bij het product zelf. Punten worden alleen toegekend voor betaalde bestellingen van klanten met een account." />
      <SettingsSection section="loyalty" title="Spaarprogramma" isAdmin={isAdmin}>
        {(v, set) => <>
          <Toggle checked={v.enabled} onChange={(x) => set({ enabled: x })} label="Spaarprogramma actief" />
          <Field label="Welkomstpunten bij nieuw account" htmlFor="lw"><input id="lw" type="number" min={0} className="input input-sm max-w-40" value={v.welcomePoints} onChange={(e) => set({ welcomePoints: Number(e.target.value) })} /></Field>
          <Toggle checked={v.rewardReminderEnabled} onChange={(x) => set({ rewardReminderEnabled: x })} label="E-mail sturen als een beloning beschikbaar is" />
          <Field label="Punten bijschrijven" htmlFor="la">
            <select id="la" className="input input-sm max-w-80" value={v.awardOn ?? 'paid'} onChange={(e) => set({ awardOn: e.target.value as 'paid' | 'delivered' })}>
              <option value="paid">Zodra de betaling binnen is</option>
              <option value="delivered">Zodra de bestelling is bezorgd</option>
            </select>
          </Field>
        </>}
      </SettingsSection>
      <CrudEditor resource="rewards" title="Beloningen" isAdmin={isAdmin} empty="Nog geen beloningen." rowTitle={(r) => r.name} fields={[
        { key: 'name', db: 'name', label: 'Naam', type: 'text', required: true, hint: 'Bijv. € 5 korting' },
        { key: 'pointsCost', db: 'points_cost', label: 'Punten', type: 'number' },
        { key: 'discountCents', db: 'discount_cents', label: 'Korting', type: 'money' },
        { key: 'sort', db: 'sort', label: 'Volgorde', type: 'number', inTable: false },
        { key: 'active', db: 'active', label: 'Actief', type: 'bool', default: true },
      ]} />
      <div className="card p-4 text-sm text-grijs">
        <p className="font-semibold text-inkt">Zo werkt het</p>
        <ul className="list-disc pl-5 mt-1 space-y-1">
          <li>Alleen klanten met een account sparen punten. Gasten zien wat ze zouden verdienen.</li>
          <li>Een beloning wordt bij het afrekenen ingewisseld en direct afgeschreven; mislukt de betaling of wordt de bestelling geannuleerd, dan komen de punten terug.</li>
          <li>Bij een terugbetaling worden verdiende punten naar verhouding teruggedraaid.</li>
          <li>Elke transactie heeft een unieke sleutel, zodat punten nooit dubbel worden geboekt.</li>
        </ul>
      </div>
    </div>
  );
}

const MSG_STATUS: Record<string, { l: string; c: string }> = {
  queued: { l: 'In wachtrij', c: 'bg-gloed-soft' }, sending: { l: 'Bezig', c: 'bg-gloed-soft' }, sent: { l: 'Verstuurd', c: 'bg-groen-soft text-groen' },
  failed: { l: 'Mislukt', c: 'bg-rood-soft text-rood' }, skipped: { l: 'Overgeslagen', c: 'bg-tegel' }, logged: { l: 'Gelogd', c: 'bg-tegel' },
};

export function Emails({ isAdmin }: { isAdmin: boolean }) {
  const [tab, setTab] = useState<'templates' | 'log' | 'campaign' | 'auto'>('templates');
  const tpl = useQuery({ queryKey: ['admin', 'email-templates'], queryFn: () => api.get<{ templates: any[]; provider: string }>('/admin/email/templates') });
  const [edit, setEdit] = useState<any | null>(null);
  const provider = tpl.data?.provider;
  return (
    <div>
      <PageHead title="E-mails" sub="Automatische e-mails, sjablonen en verzendlog" />
      {provider === 'log' && <div className="mb-4 rounded-2xl bg-gloed-soft p-4 text-sm"><b>Geen e-mailprovider gekoppeld.</b> E-mails worden opgeslagen in het verzendlog maar niet echt verstuurd. Stel <code>RESEND_API_KEY</code> en <code>EMAIL_FROM</code> als Edge Function-secret (zie SUPABASE_SETUP.md, stap 8).</div>}
      <div className="flex gap-2 mb-4 overflow-x-auto no-scrollbar">
        {([['templates', 'Sjablonen'], ['auto', 'Automatisering'], ['log', 'Verzendlog'], ['campaign', 'Campagne versturen']] as const).map(([k, l]) => <button key={k} className={`chip ${tab === k ? 'chip-active' : ''}`} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'templates' && (tpl.isLoading ? <PageLoader /> : (
        <div className="grid gap-3 md:grid-cols-2">
          {tpl.data?.templates.map((t) => (
            <div key={t.key} className="card p-4 flex items-start gap-3">
              <div className="flex-1 min-w-0">
                <p className="font-bold">{t.name} {t.is_marketing && <span className="badge bg-vuur-soft text-vuur">marketing</span>}</p>
                <p className="text-sm text-grijs line-clamp-2">{t.description}</p>
                <p className="text-xs text-grijs mt-1 truncate">Onderwerp: {t.subject}</p>
              </div>
              <div className="flex flex-col items-end gap-2">
                <span className={`badge ${t.enabled ? 'bg-groen-soft text-groen' : 'bg-tegel text-grijs'}`}>{t.enabled ? 'Aan' : 'Uit'}</span>
                <button className="btn-ghost btn-sm h-8" onClick={() => setEdit(t)}>{isAdmin ? 'Bewerken' : 'Bekijken'}</button>
              </div>
            </div>
          ))}
        </div>
      ))}
      {tab === 'auto' && <Automations isAdmin={isAdmin} />}
      {tab === 'log' && <EmailLog isAdmin={isAdmin} />}
      {tab === 'campaign' && <Campaign isAdmin={isAdmin} />}
      {edit && <TemplateEditor t={edit} isAdmin={isAdmin} onClose={() => setEdit(null)} />}
    </div>
  );
}

function Automations({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div className="space-y-4">
      <SettingsSection section="automations" title="Tijdsinstellingen" isAdmin={isAdmin} sub="Marketingmails gaan alleen naar klanten die daar toestemming voor gaven, met afmeldlink.">
        {(v, set) => <>
          <Field label="Verlaten winkelmandje: herinnering na (uur)" htmlFor="ac"><input id="ac" type="number" min={1} max={72} className="input input-sm max-w-40" value={v.abandonedCartHours} onChange={(e) => set({ abandonedCartHours: Number(e.target.value) })} /></Field>
          <Field label="Reactivatie: mail na (dagen zonder bestelling)" htmlFor="rd"><input id="rd" type="number" min={7} max={365} className="input input-sm max-w-40" value={v.reactivationDays} onChange={(e) => set({ reactivationDays: Number(e.target.value) })} /></Field>
          <Toggle checked={v.birthdayEnabled} onChange={(x) => set({ birthdayEnabled: x })} label="Verjaardagsmail versturen (alleen met geboortedatum + toestemming)" />
        </>}
      </SettingsSection>
      <div className="card p-4 text-sm text-grijs">
        <p className="font-semibold text-inkt mb-1">Wanneer gaat welke e-mail?</p>
        <ul className="list-disc pl-5 space-y-1">
          <li><b>Bestelbevestiging</b> — direct na geslaagde betaling.</li>
          <li><b>Statusupdate</b> — bij de statussen die je in het sjabloon kiest (standaard: onderweg en geannuleerd).</li>
          <li><b>Bezorgd</b> — als de bestelling op bezorgd wordt gezet.</li>
          <li><b>Punten verdiend / beloning beschikbaar</b> — als de punten zijn bijgeschreven (na betaling of na bezorging, zie Spaarpunten), alleen voor accounts.</li>
          <li><b>Verlaten winkelmandje</b> — eenmalig per mandje, alleen bij toestemming en bekend e-mailadres.</li>
          <li><b>Welkom, verificatie, wachtwoord</b> — bij registratie en op aanvraag.</li>
        </ul>
      </div>
    </div>
  );
}

function TemplateEditor({ t, isAdmin, onClose }: { t: any; isAdmin: boolean; onClose: () => void }) {
  const [f, setF] = useState({ subject: t.subject, body: t.body, enabled: t.enabled, config: t.config ?? {} });
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const save = useAction(() => api.put(`/admin/email/templates/${t.key}`, f), { ok: 'Sjabloon opgeslagen', invalidate: [['admin', 'email-templates']], onSuccess: onClose });
  const test = useAction(() => api.post<any>(`/admin/email/templates/${t.key}/test`, {}), { onSuccess: (r) => alert(`Testmail in de wachtrij gezet voor ${r.to}. Bekijk het verzendlog.`) });
  const doPreview = useAction(() => api.post<any>(`/admin/email/templates/${t.key}/preview`, { subject: f.subject, body: f.body }), { onSuccess: setPreview });
  const vars = Array.from(new Set((t.body + t.subject).match(/\{\{\s*\w+\s*\}\}/g) ?? []));
  return (
    <Modal open onClose={onClose} title={t.name} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
        <fieldset disabled={!isAdmin} className="space-y-4">
          <Toggle checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} label="Deze e-mail versturen" />
          {['verify_email', 'password_reset'].includes(t.key) && !f.enabled && <p className="text-xs text-rood">Let op: zonder deze e-mail kunnen klanten hun account niet verifiëren of hun wachtwoord niet herstellen.</p>}
          <Field label="Onderwerp" htmlFor="ts"><input id="ts" className="input input-sm" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
          <Field label="Tekst" hint={<>Variabelen: {vars.join(' ') || '—'} · **vet** · [[Knoptekst|https://…]]</>} htmlFor="tb"><textarea id="tb" className="input font-mono text-[13px]" rows={12} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
          {t.key === 'order_status' && (
            <Field label="Versturen bij status">
              <div className="flex flex-wrap gap-3">{['preparing', 'ready', 'out_for_delivery', 'cancelled'].map((s) => {
                const on = (f.config.statuses ?? []).includes(s);
                return <label key={s} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={on} onChange={() => setF({ ...f, config: { ...f.config, statuses: on ? f.config.statuses.filter((x: string) => x !== s) : [...(f.config.statuses ?? []), s] } })} />{ORDER_STATUS[s].l}</label>;
              })}</div>
            </Field>
          )}
          {t.key === 'birthday' && <Field label="Kortingscode in verjaardagsmail" hint="Maak de code aan onder Promoties" htmlFor="bc"><input id="bc" className="input input-sm" value={f.config.code ?? ''} onChange={(e) => setF({ ...f, config: { ...f.config, code: e.target.value.toUpperCase() } })} /></Field>}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          {isAdmin && <button className="btn-primary btn-sm" disabled={save.isPending}>Opslaan</button>}
          <button type="button" className="btn-ghost btn-sm" onClick={() => doPreview.mutate(undefined)}>{doPreview.isPending ? <Spinner className="size-4" /> : 'Voorbeeld'}</button>
          {isAdmin && <button type="button" className="btn-ghost btn-sm" onClick={() => test.mutate(undefined)}>Testmail naar mij</button>}
        </div>
        {preview && (
          <div className="rounded-xl border border-lijn overflow-hidden">
            <p className="bg-maan px-3 py-2 text-sm"><b>Onderwerp:</b> {preview.subject}</p>
            <iframe title="Voorbeeld e-mail" sandbox="" srcDoc={preview.html} className="w-full h-[480px] bg-[#fff]" />
          </div>
        )}
      </form>
    </Modal>
  );
}

function EmailLog({ isAdmin }: { isAdmin: boolean }) {
  const [status, setStatus] = useState('');
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const { data, isLoading } = useQuery({ queryKey: ['admin', 'email-messages', status, term], queryFn: () => api.get<any>(`/admin/email/messages${qs({ status, q: term })}`), refetchInterval: 10_000 });
  const msg = useQuery({ queryKey: ['admin', 'email-message', open], queryFn: () => api.get<any>(`/admin/email/messages/${open}`), enabled: !!open });
  const retry = useAction((id: string) => api.post(`/admin/email/messages/${id}/retry`, {}), { ok: 'Opnieuw in de wachtrij gezet', invalidate: [['admin', 'email-messages']] });
  return (
    <div className="card p-4">
      <div className="flex flex-wrap gap-2 mb-3">
        <input className="input input-sm max-w-xs" placeholder="Ontvanger of onderwerp…" value={term} onChange={(e) => setTerm(e.target.value)} />
        <select className="input input-sm w-auto" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Alle statussen</option>{Object.entries(MSG_STATUS).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}</select>
        <span className="ml-auto self-center text-xs text-grijs">Laatste 30 dagen: {data?.counts.map((c: any) => `${MSG_STATUS[c.status]?.l ?? c.status} ${c.n}`).join(' · ') || '—'}</span>
      </div>
      {isLoading ? <PageLoader /> : (
        <div className="overflow-x-auto -mx-4">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-grijs border-b border-lijn"><th className="px-4 py-2">Tijd</th><th className="px-4">Ontvanger</th><th className="px-4">Onderwerp</th><th className="px-4">Bestelling</th><th className="px-4">Status</th><th className="px-4" /></tr></thead>
            <tbody className="divide-y divide-lijn">
              {data?.messages.map((m: any) => (
                <tr key={m.id} className="hover:bg-maan">
                  <td className="px-4 py-2 whitespace-nowrap text-grijs">{dateTime(m.created_at)}</td>
                  <td className="px-4">{m.to_email}</td>
                  <td className="px-4"><button className="text-left hover:underline" onClick={() => setOpen(m.id)}>{m.subject}</button></td>
                  <td className="px-4">{m.order_number ?? '—'}</td>
                  <td className="px-4"><span className={`badge ${MSG_STATUS[m.status]?.c}`} title={m.error ?? ''}>{MSG_STATUS[m.status]?.l ?? m.status}</span>{m.error && <span className="block text-xs text-rood max-w-56 truncate">{m.error}</span>}</td>
                  <td className="px-4 text-right">{isAdmin && m.status === 'failed' && <button className="btn-ghost btn-sm h-8" onClick={() => retry.mutate(m.id)}>Opnieuw</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data?.messages.length === 0 && <p className="p-6 text-center text-grijs">Nog geen e-mails.</p>}
        </div>
      )}
      <Modal open={!!open} onClose={() => setOpen(null)} title={msg.data?.subject ?? 'E-mail'} wide>
        {msg.data ? <><p className="text-sm text-grijs mb-2">Aan {msg.data.to_email} · {dateTime(msg.data.created_at)}</p><iframe title="E-mail" sandbox="" srcDoc={msg.data.html} className="w-full h-[520px] rounded-xl border border-lijn bg-[#fff]" /></> : <PageLoader />}
      </Modal>
    </div>
  );
}

function Campaign({ isAdmin }: { isAdmin: boolean }) {
  const [f, setF] = useState({ segment: 'alle', subject: '', message: '', ctaLabel: 'Bekijk de aanbiedingen', ctaUrl: '/aanbiedingen' });
  const [count, setCount] = useState<number | null>(null);
  const dry = useAction(() => api.post<any>('/admin/email/campaign', { ...f, dryRun: true }), { onSuccess: (r) => setCount(r.recipients) });
  const send = useAction(() => api.post<any>('/admin/email/campaign', f), { invalidate: [['admin', 'email-messages']], onSuccess: (r) => { alert(`Campagne in de wachtrij gezet voor ${r.recipients} ontvangers.`); setCount(null); } });
  useEffect(() => setCount(null), [f.segment]);
  if (!isAdmin) return <div className="card p-5 text-sm text-grijs">Alleen een beheerder kan campagnes versturen.</div>;
  return (
    <form className="card p-5 space-y-4 max-w-2xl" onSubmit={(e) => { e.preventDefault(); if (count == null) dry.mutate(undefined); else if (confirm(`Versturen naar ${count} klanten?`)) send.mutate(undefined); }}>
      <p className="text-sm text-grijs">Een campagne gaat alleen naar klanten die toestemming hebben gegeven voor marketing en niet zijn geblokkeerd. Elke mail bevat een afmeldlink.</p>
      <Field label="Doelgroep" htmlFor="cs"><select id="cs" className="input input-sm" value={f.segment} onChange={(e) => setF({ ...f, segment: e.target.value })}><option value="alle">Alle klanten met toestemming</option>{Object.entries(SEGMENTS).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}</select></Field>
      <Field label="Onderwerp" htmlFor="csu"><input id="csu" className="input input-sm" required minLength={3} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
      <Field label="Bericht" hint="Begint automatisch met “Hoi {naam},”" htmlFor="cm"><textarea id="cm" className="input" rows={6} required minLength={10} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></Field>
      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="Knoptekst" htmlFor="cl"><input id="cl" className="input input-sm" value={f.ctaLabel} onChange={(e) => setF({ ...f, ctaLabel: e.target.value })} /></Field>
        <Field label="Knoplink" htmlFor="cu"><input id="cu" className="input input-sm" value={f.ctaUrl} onChange={(e) => setF({ ...f, ctaUrl: e.target.value })} /></Field>
      </div>
      {count != null && <p className="rounded-xl bg-maan p-3 text-sm"><b>{count}</b> {count === 1 ? 'klant ontvangt' : 'klanten ontvangen'} deze e-mail.</p>}
      <button className="btn-primary" disabled={dry.isPending || send.isPending || count === 0}>{dry.isPending || send.isPending ? <Spinner /> : count == null ? 'Aantal ontvangers berekenen' : <><Icon.Mail size={16} /> Versturen</>}</button>
    </form>
  );
}
