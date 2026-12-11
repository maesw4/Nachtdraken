import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useConfig } from '../lib/store';
import { CrudEditor, PageHead } from './kit';

const THEME_OPTIONS = [
  { v: 'vuur', l: 'Vuur (oranje)' }, { v: 'paars', l: 'Paars' }, { v: 'lucht', l: 'Lucht (blauw)' }, { v: 'mint', l: 'Mint (groen)' },
  { v: 'gloed', l: 'Gloed (geel)' }, { v: 'bes', l: 'Bes (roze)' }, { v: 'nacht', l: 'Nacht (donker)' }, { v: 'maan', l: 'Maan (licht)' },
];

const KIND_OPTIONS = [
  { v: 'popular', l: 'Populair (meest verkocht, 30 dagen)' },
  { v: 'deals', l: 'Aanbiedingen (producten met actieprijs)' },
  { v: 'categories', l: 'Producten uit categorieën' },
  { v: 'products', l: 'Zelf gekozen producten' },
  { v: 'collection', l: 'Producten uit een collectie' },
  { v: 'occasions', l: 'Collecties (tegels: Filmavond, Gameavond…)' },
  { v: 'bundles', l: 'Voordeelpakketten' },
  { v: 'new', l: 'Nieuw binnen (label ‘Nieuw’)' },
  { v: 'again', l: 'Vaak door jou besteld (alleen ingelogde klanten)' },
];

export default function HomepageAdmin({ isAdmin }: { isAdmin: boolean }) {
  const { data: cfg } = useConfig();
  const cats = useQuery({ queryKey: ['admin', 'categories'], queryFn: () => api.get<{ categories: { slug: string; name: string }[] }>('/admin/categories') });
  const cols = useQuery({ queryKey: ['admin', 'collections'], queryFn: () => api.get<{ items: { id: string; title: string }[] }>('/admin/collections') });
  const catOptions = (cats.data?.categories ?? cfg?.categories ?? []).map((c) => ({ v: c.slug, l: c.name }));
  const colOptions = [{ v: '', l: 'Kies een collectie…' }, ...(cols.data?.items ?? []).map((c) => ({ v: c.id, l: c.title }))];

  return (
    <div className="space-y-4">
      <PageHead title="Homepage" sub="Banners, productrijen en collecties. Wijzigingen staan direct op de website."
        actions={<a href="/" target="_blank" className="btn-ghost">Bekijk homepage</a>} />

      <CrudEditor resource="banners" title="Campagnebanners (bovenaan, schuiven automatisch)" isAdmin={isAdmin} adminOnly={false} empty="Nog geen banners."
        rowTitle={(r) => r.title} fields={[
          { key: 'title', db: 'title', label: 'Kop', type: 'text', required: true },
          { key: 'eyebrow', db: 'eyebrow', label: 'Label boven de kop', type: 'text', inTable: false, hint: 'Kort, bijv. ‘Filmavond’ of ‘Actie’.' },
          { key: 'subtitle', db: 'subtitle', label: 'Tekst', type: 'textarea', inTable: false },
          { key: 'ctaLabel', db: 'cta_label', label: 'Knoptekst', type: 'text', inTable: false },
          { key: 'ctaHref', db: 'cta_href', label: 'Link', type: 'text', default: '/winkel',
            hint: 'Bijv. /aanbiedingen, /winkel/frisdrank, /collectie/filmavond of /product/pringles-original' },
          { key: 'productIds', db: 'product_ids', label: 'Productfoto’s in de banner', type: 'products', max: 4, inTable: false,
            hint: 'Kies 3–4 producten: hun foto’s vormen de compositie. Of upload hieronder een eigen foto.' },
          { key: 'imageUrl', db: 'image_url', label: 'Eigen foto (optioneel, vervangt de productfoto’s)', type: 'image', inTable: false },
          { key: 'theme', db: 'theme', label: 'Kleur', type: 'select', default: 'vuur', options: THEME_OPTIONS },
          { key: 'startsAt', db: 'starts_at', label: 'Vanaf', type: 'datetime', inTable: false },
          { key: 'endsAt', db: 'ends_at', label: 'Tot', type: 'datetime', inTable: false },
          { key: 'sort', db: 'sort', label: 'Volgorde', type: 'number', inTable: false },
          { key: 'active', db: 'active', label: 'Actief', type: 'bool', default: true },
        ]} />

      <CrudEditor resource="home-sections" title="Productrijen op de homepage" isAdmin={isAdmin} adminOnly={false} empty="Nog geen rijen."
        rowTitle={(r) => r.title} fields={[
          { key: 'title', db: 'title', label: 'Titel', type: 'text', required: true },
          { key: 'subtitle', db: 'subtitle', label: 'Ondertitel', type: 'text', inTable: false },
          { key: 'kind', db: 'kind', label: 'Wat tonen?', type: 'select', default: 'products', options: KIND_OPTIONS },
          { key: 'categorySlugs', db: 'category_slugs', label: 'Categorieën', type: 'multi', inTable: false, options: catOptions, showIf: (f) => f.kind === 'categories' },
          { key: 'productIds', db: 'product_ids', label: 'Producten', type: 'products', max: 40, inTable: false, showIf: (f) => f.kind === 'products' },
          { key: 'collectionId', db: 'collection_id', label: 'Collectie', type: 'select', inTable: false, default: '', options: colOptions, showIf: (f) => f.kind === 'collection' },
          { key: 'link', db: 'link', label: '‘Bekijk alles’ gaat naar', type: 'text', inTable: false, hint: 'Optioneel, bijv. /winkel/snoep. Leeg = geen link.' },
          { key: 'maxItems', db: 'max_items', label: 'Maximaal aantal producten', type: 'number', default: 12, inTable: false, showIf: (f) => f.kind !== 'occasions' },
          { key: 'sort', db: 'sort', label: 'Volgorde', type: 'number', inTable: false },
          { key: 'active', db: 'active', label: 'Zichtbaar', type: 'bool', default: true },
        ]} />

      <CrudEditor resource="collections" title="Collecties per gelegenheid" isAdmin={isAdmin} adminOnly={false} empty="Nog geen collecties."
        rowTitle={(r) => r.title} fields={[
          { key: 'title', db: 'title', label: 'Naam', type: 'text', required: true },
          { key: 'slug', db: 'slug', label: 'Webadres', type: 'text', required: true, hint: 'De pagina wordt /collectie/<webadres>, bijv. filmavond.' },
          { key: 'subtitle', db: 'subtitle', label: 'Korte tekst', type: 'text', inTable: false },
          { key: 'color', db: 'color', label: 'Kleur van de tegel', type: 'color', default: '#FFE3C2' },
          { key: 'productIds', db: 'product_ids', label: 'Producten', type: 'products', max: 60,
            hint: 'De eerste vier foto’s verschijnen op de tegel. Klanten kunnen alles in één keer in hun mandje doen.' },
          { key: 'imageUrl', db: 'image_url', label: 'Eigen foto voor de tegel (optioneel)', type: 'image', inTable: false },
          { key: 'sort', db: 'sort', label: 'Volgorde', type: 'number', inTable: false },
          { key: 'active', db: 'active', label: 'Zichtbaar', type: 'bool', default: true },
        ]} />
      <p className="text-xs text-grijs">Gebruik alleen foto’s waarvoor je de rechten hebt. Productfoto’s komen uit je eigen productbeheer.</p>
    </div>
  );
}
