import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { DAYS, dateTime, euro } from '../lib/format';
import type { Me } from '../lib/types';
import { Field, Modal, PageLoader, Spinner, Stars } from '../components/ui';
import { CrudEditor, MoneyInput, PageHead, Toggle, useAction } from './kit';
import { SettingsSection } from './Marketing';

// ───────── Delivery ─────────
export function DeliverySettings({ isAdmin }: { isAdmin: boolean }) {
  const [geo, setGeo] = useState({ postcode: '', houseNumber: '' });
  const [check, setCheck] = useState({ postcode: '', houseNumber: '' });
  const lookup = useAction(() => api.post<any>('/admin/settings/geocode-origin', { ...geo, addition: '' }));
  const test = useAction(() => api.post<any>('/delivery/check', { postcode: check.postcode, houseNumber: check.houseNumber }));
  return (
    <div className="space-y-4">
      <PageHead title="Bezorging" sub="Bezorggebied, kosten, minimumbedragen en levertijden" />
      <div className="grid gap-4 xl:grid-cols-2">
        <SettingsSection section="delivery" title="Vertrekpunt & algemeen" isAdmin={isAdmin} sub="Afstanden worden hemelsbreed gemeten vanaf het vertrekpunt (je winkel/hub).">
          {(v, set) => <>
            <div className="rounded-xl bg-maan p-3 space-y-2">
              <p className="text-sm font-semibold">Vertrekpunt opzoeken via adres</p>
              <div className="flex gap-2">
                <input className="input input-sm" placeholder="Postcode" value={geo.postcode} onChange={(e) => setGeo({ ...geo, postcode: e.target.value })} />
                <input className="input input-sm w-24" placeholder="Nr." value={geo.houseNumber} onChange={(e) => setGeo({ ...geo, houseNumber: e.target.value })} />
                <button type="button" className="btn-dark btn-sm" disabled={lookup.isPending} onClick={() => lookup.mutate(undefined, { onSuccess: (a) => set({ originLat: a.lat, originLng: a.lng }) })}>Zoek</button>
              </div>
              {lookup.data && <p className="text-xs text-groen">Gevonden: {lookup.data.street} {lookup.data.houseNumber}, {lookup.data.city} — klik Opslaan.</p>}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Breedtegraad" htmlFor="olat"><input id="olat" type="number" step="0.000001" className="input input-sm" value={v.originLat} onChange={(e) => set({ originLat: Number(e.target.value) })} /></Field>
              <Field label="Lengtegraad" htmlFor="olng"><input id="olng" type="number" step="0.000001" className="input input-sm" value={v.originLng} onChange={(e) => set({ originLng: Number(e.target.value) })} /></Field>
            </div>
            <a className="text-xs underline text-grijs" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${v.originLat}&mlon=${v.originLng}#map=14/${v.originLat}/${v.originLng}`}>Bekijk op de kaart</a>
            <Field label="Gratis bezorging vanaf" htmlFor="fd"><MoneyInput id="fd" value={v.freeDeliveryFromCents} onChange={(c) => set({ freeDeliveryFromCents: c ?? 0 })} /></Field>
            <Field label="Melding buiten bezorggebied" htmlFor="oa"><textarea id="oa" className="input" rows={2} value={v.outOfAreaMessage} onChange={(e) => set({ outOfAreaMessage: e.target.value })} /></Field>
          </>}
        </SettingsSection>
        <section className="card p-5">
          <h2 className="text-lg font-bold">Bezorgcheck testen</h2>
          <p className="text-sm text-grijs">Precies dezelfde controle als klanten doen.</p>
          <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); test.mutate(undefined); }}>
            <input className="input input-sm" placeholder="Postcode" required value={check.postcode} onChange={(e) => setCheck({ ...check, postcode: e.target.value })} />
            <input className="input input-sm w-24" placeholder="Nr." required value={check.houseNumber} onChange={(e) => setCheck({ ...check, houseNumber: e.target.value })} />
            <button className="btn-dark btn-sm" disabled={test.isPending}>{test.isPending ? <Spinner className="size-4" /> : 'Check'}</button>
          </form>
          {test.data && (
            <div className={`mt-3 rounded-xl p-3 text-sm ${test.data.deliverable ? 'bg-groen-soft' : 'bg-rood-soft'}`}>
              {test.data.address && <p className="font-semibold">{test.data.address.street} {test.data.address.houseNumber}, {test.data.address.city}</p>}
              {test.data.distanceM != null && <p className="text-xs text-grijs">{(test.data.distanceM / 1000).toFixed(1).replace('.', ',')} km van het vertrekpunt</p>}
              {test.data.deliverable
                ? <p>Bezorgbaar · {test.data.zone.name} · {euro(test.data.zone.fee_cents)} · min. {euro(test.data.zone.min_order_cents)} · ±{test.data.zone.eta_minutes} min</p>
                : <p>Niet bezorgbaar{test.data.reason === 'postcode_excluded' ? ' (postcode uitgesloten)' : test.data.reason === 'outside_radius' ? ' (buiten de zones)' : test.data.reason === 'no_zones' ? ' (geen actieve zones)' : ''}. {test.data.message}</p>}
            </div>
          )}
        </section>
      </div>
      <CrudEditor resource="zones" title="Bezorgzones (ringen)" isAdmin={isAdmin} empty="Nog geen zones — zonder zone kan niemand bestellen." rowTitle={(r) => r.name} fields={[
        { key: 'name', db: 'name', label: 'Naam', type: 'text', required: true },
        { key: 'maxDistanceM', db: 'max_distance_m', label: 'Tot afstand (meter)', type: 'number', default: 3000, col: (r) => `${(r.max_distance_m / 1000).toString().replace('.', ',')} km` },
        { key: 'feeCents', db: 'fee_cents', label: 'Bezorgkosten', type: 'money' },
        { key: 'minOrderCents', db: 'min_order_cents', label: 'Minimum bestelling', type: 'money' },
        { key: 'etaMinutes', db: 'eta_minutes', label: 'Levertijd (min)', type: 'number', default: 30 },
        { key: 'active', db: 'active', label: 'Actief', type: 'bool', default: true },
      ]} />
      <CrudEditor resource="postcode-rules" idKey="pc4" title="Uitzonderingen per postcodegebied" isAdmin={isAdmin} empty="Geen uitzonderingen. Voeg een PC4 toe om een gebied altijd te weigeren (bijv. bedrijventerrein) of toe te staan buiten de ringen (dan geldt het tarief van de buitenste zone)." rowTitle={(r) => r.pc4} fields={[
        { key: 'pc4', db: 'pc4', label: 'Postcode (4 cijfers)', type: 'text', required: true },
        { key: 'rule', db: 'rule', label: 'Regel', type: 'select', options: [{ v: 'deny', l: 'Niet bezorgen' }, { v: 'allow', l: 'Wel bezorgen' }], default: 'deny' },
        { key: 'note', db: 'note', label: 'Notitie', type: 'text' },
      ]} />
      <div className="card p-4 text-sm text-grijs"><b className="text-inkt">Live tracking:</b> er is geen koeriers-GPS gekoppeld. Klanten zien daarom alleen echte statussen (ontvangen → in voorbereiding → onderweg → bezorgd) en de verwachte tijd. Zie docs/04-deployment.md voor het koppelen van een bezorgdienst.</div>
    </div>
  );
}

// ───────── Website content ─────────
export function SiteContent({ isAdmin }: { isAdmin: boolean }) {
  const prods = useQuery({ queryKey: ['admin', 'products', '', '', ''], queryFn: () => api.get<{ products: any[] }>('/admin/products') });
  const [pick, setPick] = useState(false);
  return (
    <div className="space-y-4">
      <PageHead title="Website-inhoud" sub="Homepage, banners, veelgestelde vragen en reviews" actions={<a href="/" target="_blank" className="btn-ghost">Bekijk homepage</a>} />
      <SettingsSection section="homepage" title="Homepage" isAdmin={isAdmin}>
        {(v, set) => <>
          <Field label="Mededeling bovenaan (optioneel)" hint="Bijv. ‘Vannacht extra lang open!’" htmlFor="ha"><input id="ha" className="input input-sm" value={v.announcement} onChange={(e) => set({ announcement: e.target.value })} /></Field>
          <Field label="Titel" htmlFor="ht"><input id="ht" className="input input-sm" value={v.heroTitle} onChange={(e) => set({ heroTitle: e.target.value })} /></Field>
          <Field label="Ondertitel" htmlFor="hs"><textarea id="hs" className="input" rows={2} value={v.heroSubtitle} onChange={(e) => set({ heroSubtitle: e.target.value })} /></Field>
          <div className="flex flex-wrap gap-5">
            <Toggle checked={v.showDeals} onChange={(x) => set({ showDeals: x })} label="Aanbiedingen" />
            <Toggle checked={v.showBundles} onChange={(x) => set({ showBundles: x })} label="Pakketten" />
            <Toggle checked={v.showNew} onChange={(x) => set({ showNew: x })} label="Nieuw" />
            <Toggle checked={v.showReviews} onChange={(x) => set({ showReviews: x })} label="Reviews" />
          </div>
          <Field label="Bestsellers / uitgelicht" hint="Leeg = automatisch op basis van verkoop en het label ‘Uitgelicht’.">
            <div className="flex flex-wrap gap-1.5">
              {v.featuredProductIds.map((id: string) => <span key={id} className="chip">{prods.data?.products.find((p) => p.id === id)?.name ?? '…'} <button type="button" aria-label="Verwijderen" onClick={() => set({ featuredProductIds: v.featuredProductIds.filter((x: string) => x !== id) })}>×</button></span>)}
              <button type="button" className="chip" onClick={() => setPick(true)}>+ Kiezen</button>
            </div>
            <Modal open={pick} onClose={() => setPick(false)} title="Uitgelichte producten">
              <div className="max-h-[60vh] overflow-y-auto space-y-1">
                {prods.data?.products.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-sm py-1"><input type="checkbox" checked={v.featuredProductIds.includes(p.id)} onChange={(e) => set({ featuredProductIds: e.target.checked ? [...v.featuredProductIds, p.id].slice(0, 24) : v.featuredProductIds.filter((x: string) => x !== p.id) })} />{p.name}</label>
                ))}
              </div>
              <button type="button" className="btn-dark w-full mt-3" onClick={() => setPick(false)}>Klaar (vergeet niet op te slaan)</button>
            </Modal>
          </Field>
        </>}
      </SettingsSection>
      <CrudEditor resource="banners" title="Banners" isAdmin={isAdmin} adminOnly={false} empty="Nog geen banners." rowTitle={(r) => r.title} fields={[
        { key: 'title', db: 'title', label: 'Titel', type: 'text', required: true },
        { key: 'subtitle', db: 'subtitle', label: 'Tekst', type: 'textarea', inTable: false },
        { key: 'ctaLabel', db: 'cta_label', label: 'Knoptekst', type: 'text', inTable: false },
        { key: 'ctaHref', db: 'cta_href', label: 'Knoplink', type: 'text', default: '/winkel', hint: 'Bijv. /aanbiedingen of /winkel?categorie=snacks' },
        { key: 'imageUrl', db: 'image_url', label: 'Afbeelding', type: 'image' },
        { key: 'theme', db: 'theme', label: 'Kleur', type: 'select', default: 'nacht', options: [{ v: 'nacht', l: 'Nacht (donker)' }, { v: 'vuur', l: 'Vuur (oranje)' }, { v: 'gloed', l: 'Gloed (geel)' }, { v: 'maan', l: 'Maan (licht)' }] },
        { key: 'startsAt', db: 'starts_at', label: 'Vanaf', type: 'datetime', inTable: false },
        { key: 'endsAt', db: 'ends_at', label: 'Tot', type: 'datetime' },
        { key: 'sort', db: 'sort', label: 'Volgorde', type: 'number' },
        { key: 'active', db: 'active', label: 'Actief', type: 'bool', default: true },
      ]} />
      <CrudEditor resource="faqs" title="Veelgestelde vragen" isAdmin={isAdmin} adminOnly={false} empty="Nog geen vragen." rowTitle={(r) => r.question} fields={[
        { key: 'question', db: 'question', label: 'Vraag', type: 'text', required: true },
        { key: 'answer', db: 'answer', label: 'Antwoord', type: 'textarea', required: true },
        { key: 'sort', db: 'sort', label: 'Volgorde', type: 'number' },
        { key: 'active', db: 'active', label: 'Zichtbaar', type: 'bool', default: true },
      ]} />
      <CrudEditor resource="reviews" title="Reviews (alleen echte klantreviews publiceren)" isAdmin={isAdmin} adminOnly={false} empty="Nog geen reviews. Klanten kunnen een review achterlaten bij een bezorgde bestelling; jij keurt ze hier goed." rowTitle={(r) => r.author} fields={[
        { key: 'author', db: 'author', label: 'Naam', type: 'text', required: true },
        { key: 'city', db: 'city', label: 'Plaats', type: 'text', inTable: false },
        { key: 'rating', db: 'rating', label: 'Sterren', type: 'number', default: 5, col: (r) => <Stars n={r.rating} size={14} /> },
        { key: 'body', db: 'body', label: 'Review', type: 'textarea', required: true },
        { key: 'approved', db: 'approved', label: 'Goedgekeurd', type: 'bool' },
      ]} />
      <p className="text-xs text-grijs">Let op: nep- of gekochte reviews publiceren is verboden (oneerlijke handelspraktijk). Reviews die aan een bestelling gekoppeld zijn, zijn aantoonbaar van echte klanten.</p>
    </div>
  );
}

// ───────── Store settings ─────────
export function StoreSettings({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div className="space-y-4">
      <PageHead title="Instellingen" sub="Bedrijfsgegevens, openingstijden, klantsegmenten en wettelijke instellingen" />
      <div className="grid gap-4 xl:grid-cols-2">
        <SettingsSection section="store" title="Bedrijfsgegevens" isAdmin={isAdmin} sub="Zichtbaar in de footer, e-mails en klantenservice.">
          {(v, set) => <>
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="Winkelnaam" htmlFor="sn"><input id="sn" className="input input-sm" value={v.name} onChange={(e) => set({ name: e.target.value })} /></Field>
              <Field label="Slogan" htmlFor="stg"><input id="stg" className="input input-sm" value={v.tagline} onChange={(e) => set({ tagline: e.target.value })} /></Field>
              <Field label="Telefoon" htmlFor="sp"><input id="sp" className="input input-sm" value={v.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
              <Field label="WhatsApp (bijv. 31612345678)" htmlFor="sw"><input id="sw" className="input input-sm" value={v.whatsapp} onChange={(e) => set({ whatsapp: e.target.value.replace(/[^\d+]/g, '') })} /></Field>
              <Field label="E-mail klantenservice" htmlFor="se"><input id="se" type="email" className="input input-sm" value={v.email} onChange={(e) => set({ email: e.target.value })} /></Field>
              <Field label="Straat + nr." htmlFor="ss"><input id="ss" className="input input-sm" value={v.street} onChange={(e) => set({ street: e.target.value })} /></Field>
              <Field label="Postcode" htmlFor="spc"><input id="spc" className="input input-sm" value={v.postcode} onChange={(e) => set({ postcode: e.target.value })} /></Field>
              <Field label="Plaats" htmlFor="sc"><input id="sc" className="input input-sm" value={v.city} onChange={(e) => set({ city: e.target.value })} /></Field>
              <Field label="KvK-nummer" htmlFor="sk"><input id="sk" className="input input-sm" value={v.kvk} onChange={(e) => set({ kvk: e.target.value })} /></Field>
              <Field label="Btw-nummer" htmlFor="sb"><input id="sb" className="input input-sm" value={v.btw} onChange={(e) => set({ btw: e.target.value })} /></Field>
            </div>
            {(!v.kvk || !v.btw) && <p className="text-xs rounded-lg bg-gloed-soft p-2">KvK- en btw-nummer zijn wettelijk verplicht op je website en in e-mails.</p>}
          </>}
        </SettingsSection>
        <SettingsSection section="hours" title="Openingstijden" isAdmin={isAdmin} sub="Sluitingstijd vóór openingstijd = open tot na middernacht (bijv. 18:00–04:00). Tijden in Nederlandse tijd.">
          {(v, set) => <>
            {[1, 2, 3, 4, 5, 6, 0].map((d) => {
              const row = v.days.find((x: any) => x.day === d);
              const upd = (p: any) => set({ days: v.days.map((x: any) => (x.day === d ? { ...x, ...p } : x)) });
              return (
                <div key={d} className="flex items-center gap-2">
                  <span className="w-24 capitalize text-sm font-medium">{DAYS[d]}</span>
                  <input type="time" className="input input-sm w-28" disabled={row.closed} value={row.open} onChange={(e) => upd({ open: e.target.value })} />
                  <span>–</span>
                  <input type="time" className="input input-sm w-28" disabled={row.closed} value={row.close} onChange={(e) => upd({ close: e.target.value })} />
                  <label className="text-sm flex items-center gap-1 ml-2"><input type="checkbox" checked={row.closed} onChange={(e) => upd({ closed: e.target.checked })} /> gesloten</label>
                </div>
              );
            })}
            <Field label="Laatste bestelling (minuten vóór sluiting)" htmlFor="lo"><input id="lo" type="number" min={0} max={120} className="input input-sm max-w-32" value={v.lastOrderMinutesBeforeClose} onChange={(e) => set({ lastOrderMinutesBeforeClose: Number(e.target.value) })} /></Field>
            <p className="text-xs rounded-lg bg-gloed-soft p-2">Controleer of je gemeente nachtopenstelling/bezorging toestaat (Winkeltijdenwet + APV). Zie docs/03-legal.md.</p>
          </>}
        </SettingsSection>
        <SettingsSection section="crm" title="Klantsegmenten" isAdmin={isAdmin} sub="Bepaalt wie als VIP, nieuw, inactief of grote besteder telt.">
          {(v, set) => <div className="grid sm:grid-cols-2 gap-3">
            <Field label="VIP vanaf totaal besteed" htmlFor="cv"><MoneyInput id="cv" value={v.vipSpentCents} onChange={(c) => set({ vipSpentCents: c ?? 0 })} /></Field>
            <Field label="…of vanaf aantal bestellingen" htmlFor="co"><input id="co" type="number" min={1} className="input input-sm" value={v.vipOrders} onChange={(e) => set({ vipOrders: Number(e.target.value) })} /></Field>
            <Field label="Grote besteder: gem. bestelling vanaf" htmlFor="ch"><MoneyInput id="ch" value={v.highSpendAovCents} onChange={(c) => set({ highSpendAovCents: c ?? 0 })} /></Field>
            <Field label="Nieuw: eerste bestelling binnen (dagen)" htmlFor="cn"><input id="cn" type="number" min={1} className="input input-sm" value={v.newDays} onChange={(e) => set({ newDays: Number(e.target.value) })} /></Field>
            <Field label="Inactief na (dagen)" htmlFor="ci"><input id="ci" type="number" min={1} className="input input-sm" value={v.inactiveDays} onChange={(e) => set({ inactiveDays: Number(e.target.value) })} /></Field>
          </div>}
        </SettingsSection>
        <SettingsSection section="legal" title="Alcohol (18+)" isAdmin={isAdmin} sub="Standaard uit. Zet dit pas aan als alles juridisch geregeld is.">
          {(v, set) => <>
            <div className="text-sm rounded-xl bg-rood-soft p-3 space-y-1">
              <p className="font-semibold">Voordat je alcohol online verkoopt heb je nodig:</p>
              <ul className="list-disc pl-5">
                <li>Een geldige vergunning/registratie volgens de Alcoholwet (gemeente).</li>
                <li>Een vastgelegde ‘geborgde werkwijze’ voor leeftijdscontrole bij aankoop én bij bezorging.</li>
                <li>Bezorgers die aan de deur ID controleren — dit systeem dwingt dat af: een bestelling met 18+-producten kan pas op ‘bezorgd’ na een vastgelegde ID-check.</li>
              </ul>
              <p>Tabak en e-sigaretten mogen in Nederland niet online worden verkocht en zijn altijd geblokkeerd.</p>
            </div>
            <Field label="Vergunning-/registratienummer" htmlFor="ll"><input id="ll" className="input input-sm" value={v.alcoholLicence} onChange={(e) => set({ alcoholLicence: e.target.value })} /></Field>
            <Toggle checked={v.alcoholSalesEnabled} onChange={(x) => set({ alcoholSalesEnabled: x })} label="Alcoholverkoop inschakelen" />
          </>}
        </SettingsSection>
      </div>
    </div>
  );
}

// ───────── Staff + audit log ─────────
export function Staff({ me }: { me: Me }) {
  const staff = useQuery({ queryKey: ['admin', 'staff'], queryFn: () => api.get<{ staff: any[] }>('/admin/staff') });
  const log = useQuery({ queryKey: ['admin', 'audit'], queryFn: () => api.get<{ entries: any[] }>('/admin/audit') });
  const [nw, setNw] = useState<any | null>(null);
  const create = useAction(() => api.post('/admin/staff', nw), { ok: 'Medewerker aangemaakt', invalidate: [['admin', 'staff']], onSuccess: () => setNw(null) });
  const patch = useAction((v: { id: string; b: any }) => api.patch(`/admin/staff/${v.id}`, v.b), { ok: 'Bijgewerkt', invalidate: [['admin', 'staff']] });
  return (
    <div className="space-y-4">
      <PageHead title="Medewerkers & log" actions={<button className="btn-primary" onClick={() => setNw({ name: '', email: '', password: '', role: 'staff' })}>Medewerker toevoegen</button>} />
      <section className="card p-5">
        <h2 className="text-lg font-bold mb-3">Medewerkers</h2>
        {staff.isLoading ? <PageLoader /> : (
          <table className="w-full text-sm"><tbody className="divide-y divide-lijn">
            {staff.data?.staff.map((s) => (
              <tr key={s.id}>
                <td className="py-2"><p className="font-semibold">{s.name}{s.id === me.id && ' (jij)'}</p><p className="text-xs text-grijs">{s.email}</p></td>
                <td>
                  <select className="input input-sm w-auto" disabled={s.id === me.id} value={s.role} onChange={(e) => patch.mutate({ id: s.id, b: { role: e.target.value } })}><option value="staff">Medewerker</option><option value="admin">Beheerder</option></select>
                </td>
                <td className="text-right">{s.id !== me.id && <Toggle checked={!s.disabled} onChange={(v) => patch.mutate({ id: s.id, b: { disabled: !v } })} label={s.disabled ? 'Geblokkeerd' : 'Actief'} />}</td>
              </tr>
            ))}
          </tbody></table>
        )}
        <p className="text-xs text-grijs mt-3"><b>Medewerker</b>: bestellingen, producten, klanten, klantenservice en website-inhoud. <b>Beheerder</b>: daarnaast instellingen, prijzen-/kortingsbeheer, terugbetalingen, puntencorrecties, campagnes en medewerkers.</p>
      </section>
      <section className="card p-5">
        <h2 className="text-lg font-bold mb-3">Activiteitenlog</h2>
        {log.isLoading ? <PageLoader /> : (
          <div className="max-h-[520px] overflow-y-auto">
            <table className="w-full text-sm"><tbody className="divide-y divide-lijn">
              {log.data?.entries.map((e) => (
                <tr key={e.id}><td className="py-1.5 pr-3 text-grijs whitespace-nowrap">{dateTime(e.created_at)}</td><td className="pr-3">{e.user_name ?? 'Systeem'}</td><td className="pr-3">{e.action}</td><td className="text-grijs">{e.entity}{e.entity_id ? ` · ${String(e.entity_id).slice(0, 12)}` : ''}</td></tr>
              ))}
            </tbody></table>
            {!log.data?.entries.length && <p className="text-sm text-grijs">Nog geen activiteiten.</p>}
          </div>
        )}
      </section>
      <Modal open={!!nw} onClose={() => setNw(null)} title="Medewerker toevoegen">
        {nw && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); create.mutate(undefined); }}>
            <Field label="Naam" htmlFor="nn"><input id="nn" className="input input-sm" required value={nw.name} onChange={(e) => setNw({ ...nw, name: e.target.value })} /></Field>
            <Field label="E-mail" htmlFor="ne"><input id="ne" type="email" className="input input-sm" required value={nw.email} onChange={(e) => setNw({ ...nw, email: e.target.value })} /></Field>
            <Field label="Tijdelijk wachtwoord" hint="Minimaal 10 tekens. Laat de medewerker dit zelf wijzigen." htmlFor="np"><input id="np" type="password" autoComplete="new-password" className="input input-sm" required minLength={10} value={nw.password} onChange={(e) => setNw({ ...nw, password: e.target.value })} /></Field>
            <Field label="Rol" htmlFor="nr"><select id="nr" className="input input-sm" value={nw.role} onChange={(e) => setNw({ ...nw, role: e.target.value })}><option value="staff">Medewerker</option><option value="admin">Beheerder</option></select></Field>
            <button className="btn-primary w-full" disabled={create.isPending}>{create.isPending ? <Spinner /> : 'Aanmaken'}</button>
          </form>
        )}
      </Modal>
    </div>
  );
}
