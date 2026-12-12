// Legal pages. NOTE (internal): these texts are a solid starting point based on Dutch/EU rules
// but MUST be reviewed by a lawyer before launch — see docs/03-legal.md.
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useConfig, useTitle } from '../lib/store';
import { ProductImage } from '../components/ui';
import { openConsent } from '../components/Consent';

function LegalPage({ title, updated, children }: { title: string; updated: string; children: React.ReactNode }) {
  useTitle(title);
  return (
    <div className="container-x py-8 max-w-3xl">
      <h1 className="text-3xl sm:text-5xl font-extrabold">{title}</h1>
      <p className="text-sm text-grijs mt-2">Laatst bijgewerkt: {updated}</p>
      <div className="mt-8 card p-6 sm:p-8 space-y-4 text-[15px] leading-relaxed [&_h2]:text-xl [&_h2]:font-bold [&_h2]:pt-3 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_a]:underline [&_a:hover]:text-vuur">{children}</div>
    </div>
  );
}

function useCompany() {
  const { data } = useConfig();
  const s = data?.store;
  return {
    name: s?.name ?? 'Nachtdraken', address: s ? `${s.street}, ${s.postcode} ${s.city}` : '', email: s?.email ?? '', phone: s?.phone ?? '',
    kvk: s?.kvk || '[KvK-nummer]', btw: s?.btw || '[btw-nummer]',
  };
}

export function Privacy() {
  const c = useCompany();
  return (
    <LegalPage title="Privacybeleid" updated="12 december 2026">
      <p>{c.name} ({c.address}, KvK {c.kvk}) is verantwoordelijk voor de verwerking van je persoonsgegevens zoals beschreven in dit privacybeleid. Vragen? Mail naar <a className="underline" href={`mailto:${c.email}`}>{c.email}</a>.</p>
      <h2>Welke gegevens verwerken we en waarom?</h2>
      <ul>
        <li><strong>Bestellen en bezorgen</strong> — naam, e-mailadres, telefoonnummer, bezorgadres, bestelde producten en bezorginstructies. Grondslag: uitvoering van de overeenkomst.</li>
        <li><strong>Betalen</strong> — betaalstatus en betaalmethode. Betalingen lopen via Mollie; wij ontvangen of bewaren geen bank- of kaartgegevens.</li>
        <li><strong>Leeftijdscontrole</strong> — bij 18+-producten je opgegeven geboortedatum en het resultaat van de ID-controle bij aflevering (gecontroleerd ja/nee, door wie en wanneer). We maken géén kopie van je identiteitsbewijs. Grondslag: wettelijke verplichting (Alcoholwet).</li>
        <li><strong>Account en spaarpunten</strong> — accountgegevens, bestelgeschiedenis, puntensaldo en -transacties, opgeslagen adressen. Grondslag: overeenkomst.</li>
        <li><strong>Klantenservice</strong> — je berichten en onze antwoorden, gekoppeld aan je bestelling als je die noemt.</li>
        <li><strong>Marketing-e-mail</strong> — alleen als je daar toestemming voor geeft. Je kunt je via elke mail of in je account afmelden.</li>
        <li><strong>Locatie</strong> — als je “Gebruik mijn locatie” kiest, gebruiken we je locatie eenmalig om je adres op te zoeken. We bewaren de locatie niet.</li>
        <li><strong>Websitestatistieken</strong> — alleen als je in de cookiemelding op “Accepteren” klikt. Zie hieronder.</li>
      </ul>
      <h2>Websitestatistieken (analytics)</h2>
      <p>Om de winkel te verbeteren willen we weten hoe de website gebruikt wordt: hoeveel bezoekers er zijn, welke pagina’s en producten bekeken worden, hoe lang bezoekers actief zijn en waar mensen afhaken bij het bestellen. Dat meten we <strong>alleen met je toestemming</strong> (grondslag: toestemming, art. 6 lid 1 sub a AVG). Je kunt je keuze altijd wijzigen via “Cookie-instellingen” onderaan elke pagina; intrekken werkt direct voor de toekomst.</p>
      <ul>
        <li><strong>Wat we vastleggen:</strong> een willekeurig sessienummer en een willekeurig bezoekersnummer (in je browser opgeslagen), het type apparaat (mobiel, tablet of desktop, afgeleid van de schermbreedte), de bezochte pagina’s (zonder zoektermen of andere gegevens uit het webadres), bekeken en aangeklikte producten, wat je in je mandje legt of eruit haalt, of je begint met afrekenen, de naam van de website waar je vandaan kwam (bijv. google.com) en hoe lang je de pagina actief gebruikt.</li>
        <li><strong>Wat we níet vastleggen:</strong> je naam, e-mailadres, telefoonnummer, adres, account, IP-adres of zoektermen. Statistieken worden niet aan je account of klantgegevens gekoppeld. Of een bezoek tot een bestelling leidde, registreert onze server zelf na een geslaagde betaling, zonder het bestelnummer of je gegevens in de statistieken op te slaan.</li>
        <li><strong>Waar:</strong> in onze eigen database bij Supabase (EU). Daarnaast gebruiken we Vercel Web Analytics voor geanonimiseerde paginabezoeken. Dat werkt zonder cookies en slaat geen IP-adressen op; Vercel is onze hostingpartij en verwerker.</li>
        <li><strong>Hoe lang:</strong> 13 maanden, daarna automatisch verwijderd.</li>
        <li><strong>Wie kan erbij:</strong> alleen beheerders van Nachtdraken, en alleen als totalen in het beheerdashboard.</li>
      </ul>
      <h2>Met wie delen we gegevens?</h2>
      <p>Alleen met partijen die we nodig hebben: onze betaalprovider (Mollie), onze e-maildienst en onze hostingpartij. Met hen hebben we verwerkersovereenkomsten. Adressen worden opgezocht via de openbare PDOK Locatieserver van de Nederlandse overheid. We verkopen je gegevens nooit.</p>
      <h2>Hoe lang bewaren we gegevens?</h2>
      <p>Bestel- en betaalgegevens bewaren we 7 jaar (fiscale bewaarplicht). Accountgegevens tot je je account verwijdert. Berichten aan de klantenservice 2 jaar. Niet-afgeronde winkelmandjes maximaal 60 dagen. Anonieme websitestatistieken 13 maanden.</p>
      <h2>Je rechten</h2>
      <p>Je hebt recht op inzage, correctie, verwijdering, beperking, overdraagbaarheid en bezwaar. In je account kun je je gegevens downloaden en je account verwijderen. Je kunt ook een klacht indienen bij de Autoriteit Persoonsgegevens.</p>
      <h2>Cookies</h2>
      <p>Zie ons <Link to="/cookies" className="underline">cookiebeleid</Link>.</p>
    </LegalPage>
  );
}

export function Cookies() {
  return (
    <LegalPage title="Cookiebeleid" updated="12 december 2026">
      <p>We gebruiken geen advertentie- of trackingcookies van derden. We gebruiken lokale opslag in je browser (vergelijkbaar met cookies) voor twee doelen.</p>
      <h2>Noodzakelijk (altijd aan)</h2>
      <ul>
        <li><code>nd_auth</code> — houdt je ingelogd.</li>
        <li><code>nd_cart</code> — onthoudt je winkelmandje (60 dagen).</li>
        <li><code>nd_locatie</code> — onthoudt het adres waarvoor je de bezorging hebt gecontroleerd. Je kunt dit wissen met “Ander adres”.</li>
        <li><code>nd_thema</code> — onthoudt of je de lichte of donkere weergave gebruikt.</li>
        <li><code>nd_consent</code> — onthoudt je keuze in de cookiemelding.</li>
      </ul>
      <h2>Statistieken (alleen na “Accepteren”)</h2>
      <ul>
        <li><code>nd_as</code> — willekeurig sessienummer; verloopt na 30 minuten zonder activiteit.</li>
        <li><code>nd_vid</code> — willekeurig bezoekersnummer, om unieke en terugkerende bezoekers te kunnen schatten.</li>
        <li>Vercel Web Analytics — telt paginabezoeken zonder cookies en zonder IP-adressen op te slaan.</li>
      </ul>
      <p>Kies je “Alleen noodzakelijk”, dan meten we niets en worden <code>nd_as</code> en <code>nd_vid</code> verwijderd. Wat we precies vastleggen staat in ons <Link to="/privacy" className="underline">privacybeleid</Link>.</p>
      <p><button type="button" className="btn-ghost btn-sm" onClick={openConsent}>Cookie-instellingen wijzigen</button></p>
      <p>Lettertypen worden vanaf onze eigen server geladen; er gaan geen gegevens naar externe partijen zoals Google Fonts.</p>
    </LegalPage>
  );
}

export function Terms() {
  const c = useCompany();
  return (
    <LegalPage title="Algemene voorwaarden" updated="8 december 2026">
      <h2>1. Wie zijn wij</h2>
      <p>{c.name}, {c.address}. KvK {c.kvk}, btw {c.btw}. Bereikbaar via {c.email} en {c.phone}.</p>
      <h2>2. Aanbod en prijzen</h2>
      <p>Alle prijzen zijn in euro’s en inclusief btw. Statiegeld, bezorgkosten en eventuele kortingen zie je apart vóór je bestelt. Aanbiedingen gelden zolang de voorraad strekt en binnen de aangegeven periode. Kennelijke vergissingen binden ons niet.</p>
      <h2>3. Bestellen</h2>
      <p>De overeenkomst komt tot stand zodra je betaling is ontvangen; je krijgt dan een orderbevestiging per e-mail. We kunnen een bestelling weigeren of annuleren als een product niet leverbaar is, je adres buiten ons bezorggebied valt of als er sprake is van misbruik. Als je al betaald hebt, betalen we het volledige bedrag terug.</p>
      <h2>4. Bezorging</h2>
      <p>We bezorgen alleen binnen ons bezorggebied en binnen de openingstijden. De bezorgtijd is een inschatting. Ben je niet thuis of niet bereikbaar, dan nemen we contact met je op; lukt bezorging niet, dan kunnen we de bestelling (deels) annuleren.</p>
      <h2>5. Alcohol en leeftijdsgrenzen</h2>
      <p>Alcohol verkopen en bezorgen we uitsluitend aan personen van 18 jaar en ouder. We vragen je geboortedatum bij het bestellen en controleren bij aflevering altijd een geldig identiteitsbewijs. Kun je je niet legitimeren of ben je jonger dan 18, dan geven we de 18+-producten niet af en betalen we die producten terug. We bezorgen geen alcohol aan personen die kennelijk onder invloed zijn. Tabak en e-sigaretten verkopen we niet online. Zie ook <Link to="/alcohol" className="underline">Alcohol & leeftijdscontrole</Link>.</p>
      <h2>6. Herroepingsrecht</h2>
      <p>Voor bederfelijke producten, producten met een beperkte houdbaarheid (zoals gekoelde en diepvriesproducten) en producten die om hygiënische redenen zijn verzegeld en waarvan de verzegeling is verbroken, geldt <strong>geen</strong> herroepingsrecht (artikel 6:230p BW). Voor overige, ongeopende producten heb je 14 dagen bedenktijd na ontvangst; neem dan contact met ons op.</p>
      <h2>7. Klachten</h2>
      <p>Klopt er iets niet? Laat het ons binnen 24 uur na bezorging weten via de klantenservice, met je bestelnummer. Ontbrekende of beschadigde producten vergoeden we. Kom je er met ons niet uit, dan kun je terecht bij het Europese ODR-platform: ec.europa.eu/consumers/odr.</p>
      <h2>8. Spaarpunten</h2>
      <p>Spaarpunten hebben geen geldwaarde en zijn niet inwisselbaar voor geld. Punten worden bijgeschreven na bezorging en ingetrokken bij annulering of terugbetaling. We mogen het spaarprogramma wijzigen of beëindigen; bestaande punten blijven dan ten minste 3 maanden inwisselbaar.</p>
      <h2>9. Toepasselijk recht</h2>
      <p>Op deze voorwaarden is Nederlands recht van toepassing.</p>
    </LegalPage>
  );
}

export function AlcoholPage() {
  const { data } = useConfig();
  return (
    <LegalPage title="Alcohol & leeftijdscontrole" updated="8 december 2026">
      <p><strong>Geen 18, geen alcohol.</strong> Zo werkt onze leeftijdscontrole:</p>
      <ul>
        <li><strong>Bij het bestellen</strong> vraag je bij 18+-producten je geboortedatum op te geven. Ben je jonger dan 18, dan kun je deze producten niet bestellen.</li>
        <li><strong>Bij de deur</strong> controleert onze bezorger altijd je geldige identiteitsbewijs (paspoort, ID-kaart of rijbewijs). De bezorger legt vast dát er is gecontroleerd; we maken geen kopie van je ID.</li>
        <li>Kun je je niet legitimeren, ben je jonger dan 18 of lijk je onder invloed? Dan nemen we de 18+-producten weer mee en betalen we die terug. De rest van je bestelling krijg je gewoon.</li>
        <li>We geven 18+-producten niet af aan een ander dan een meerderjarige die zich kan legitimeren.</li>
      </ul>
      <p>Tabak, e-sigaretten en vapes mogen in Nederland niet online worden verkocht. Die vind je daarom niet in onze winkel.</p>
      {!data?.alcoholSalesEnabled && <p className="rounded-xl bg-gloed-soft p-3">Alcohol is op dit moment nog niet online te bestellen.</p>}
    </LegalPage>
  );
}

interface Credit { name: string; slug: string; imageUrl: string | null; credit: string; sourceUrl: string | null; license: string | null }

export function ImageCredits() {
  const { data, isLoading } = useQuery({ queryKey: ['image-credits'], queryFn: () => api.get<{ credits: Credit[] }>('/image-credits') });
  return (
    <LegalPage title="Beeldverantwoording" updated="8 december 2026">
      <p>Een deel van onze productfoto’s komt van de open databanken <a href="https://world.openfoodfacts.org" target="_blank" rel="noopener noreferrer">Open Food Facts</a>, <a href="https://world.openbeautyfacts.org" target="_blank" rel="noopener noreferrer">Open Beauty Facts</a> en <a href="https://world.openproductsfacts.org" target="_blank" rel="noopener noreferrer">Open Products Facts</a>. Die foto’s zijn gemaakt door vrijwillige bijdragers en vrijgegeven onder de licentie <a href="https://creativecommons.org/licenses/by-sa/3.0/deed.nl" target="_blank" rel="noopener noreferrer license">Creative Commons Naamsvermelding-GelijkDelen 3.0</a>.</p>
      <p>Wij hebben de achtergrond verwijderd en de foto’s bijgesneden en geschaald. Die bewerkte versies delen we onder dezelfde licentie. Merknamen en verpakkingen zijn eigendom van de fabrikanten.</p>
      <h2>Per product</h2>
      {isLoading ? <p>Laden…</p> : !data?.credits.length ? <p>Er zijn op dit moment geen foto’s met een bronvermelding.</p> : (
        <ul className="grid gap-2 sm:grid-cols-2 !pl-0 !list-none !space-y-0">
          {data.credits.map((c) => (
            <li key={c.slug} className="flex items-center gap-3 rounded-2xl border border-lijn bg-kaart p-2 text-sm">
              <ProductImage src={c.imageUrl} alt="" className="size-14 shrink-0 rounded-xl" />
              <span className="min-w-0">
                <Link to={`/product/${c.slug}`} className="font-semibold hover:underline">{c.name}</Link><br />
                <span className="text-grijs">{c.sourceUrl ? <a href={c.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline">{c.credit}</a> : c.credit}{c.license ? ` · ${c.license}` : ''}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </LegalPage>
  );
}
