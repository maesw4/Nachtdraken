// Starter catalogue: real branded products sold in Dutch shops, with real packshots.
//
// Photos: Open Food Facts / Open Beauty Facts / Open Products Facts contributors, licensed CC BY-SA 3.0
// (https://creativecommons.org/licenses/by-sa/3.0/deed.nl). They were cut out from their background and resized;
// those derivatives are shared under the same licence. Each product keeps its source page in image_source_url,
// and the product page shows the credit. Files: server/seed-assets/products/<slug>.webp (see CREDITS.md there).
//
// Prices are realistic night-shop prices (above supermarket level) and are meant to be edited in the beheerpaneel.

export type Src = 'food' | 'beauty' | 'products';

export interface CatalogCategory { slug: string; name: string; color: string; description: string; restriction?: 'alcohol' }

export interface CatalogProduct {
  cat: string; name: string; desc: string;
  price: number; promo?: number; deposit?: number;
  unit: string; size?: [number, 'ml' | 'g'];   // size → unit price label (€/l or €/kg)
  points: number; tags: string[];
  featured?: boolean; isNew?: boolean; stock?: number;
  code?: string; src?: Src;                    // Open (Food|Beauty|Products) Facts barcode of the photographed pack
  bundle?: [string, number][];                 // bundles: product name → qty
}

export const CATEGORIES: CatalogCategory[] = [
  { slug: 'frisdrank', name: 'Frisdrank', color: '#D7ECFF', description: 'IJskoude cola, ijsthee, sinas en water.' },
  { slug: 'energy', name: 'Energy drinks', color: '#E2F7C8', description: 'Energiedrank voor de lange nachten. Niet aanbevolen voor kinderen en zwangere vrouwen.' },
  { slug: 'chips', name: 'Chips', color: '#FFE3C2', description: 'Zakken chips, Pringles en tortillachips.' },
  { slug: 'snacks', name: 'Snacks', color: '#F3EBD8', description: 'Nootjes, crackers en koekjes.' },
  { slug: 'snoep', name: 'Snoep', color: '#FFD6E0', description: 'Drop, winegums, Mentos en meer.' },
  { slug: 'chocolade', name: 'Chocolade', color: '#EBD9CC', description: 'Repen, Tony’s en alles met chocola.' },
  { slug: 'ijs', name: 'IJs', color: '#E8E1FF', description: 'Bekers, hoorntjes en ijsjes uit de vriezer.' },
  { slug: 'zuivel', name: 'Zuivel', color: '#E3F1FA', description: 'Melk, Chocomel, vla en yoghurtdrank.' },
  { slug: 'broodjes', name: 'Broodjes', color: '#FBE7C6', description: 'Croissants, saucijzenbroodjes en zoete broodjes.' },
  { slug: 'kant-en-klaar', name: 'Kant-en-klaar', color: '#FFE0D1', description: 'Diepvriespizza, soep en snelle maaltijden.' },
  { slug: 'benodigdheden', name: 'Benodigdheden', color: '#E6E8EE', description: 'Batterijen, wc-papier, tandpasta en andere dingen die je ’s nachts ineens nodig hebt.' },
  { slug: 'bier-wijn', name: 'Bier', color: '#FFF1BF', description: 'Alleen voor 18+. De bezorger controleert altijd je ID.', restriction: 'alcohol' },
  { slug: 'pakketten', name: 'Voordeelpakketten', color: '#FFD9C7', description: 'Slim samengestelde pakketten met korting.' },
];

export const PRODUCTS: CatalogProduct[] = [
  // ── Frisdrank ──
  { cat: 'frisdrank', name: 'Coca-Cola Original 1 liter', price: 299, promo: 249, deposit: 15, unit: '1 liter', size: [1000, 'ml'], points: 5, featured: true, tags: ['cola', 'coca-cola', 'frisdrank'], code: '5449000054227', desc: 'De originele Coca-Cola in een fles van een liter. Lekker koud uit onze koeling.' },
  { cat: 'frisdrank', name: 'Coca-Cola Zero cafeïnevrij blik', price: 149, deposit: 15, unit: '330 ml', size: [330, 'ml'], points: 2, tags: ['cola', 'zero', 'suikervrij', 'cafeinevrij'], code: '5449000233295', desc: 'Coca-Cola zonder suiker en zonder cafeïne. Ideaal voor laat op de avond.' },
  { cat: 'frisdrank', name: 'Fanta Orange 1,5 liter', price: 299, deposit: 25, unit: '1,5 liter', size: [1500, 'ml'], points: 5, tags: ['fanta', 'sinas', 'frisdrank'], code: '5449000052926', desc: 'Bruisende sinaasappelfrisdrank in een grote fles om te delen.' },
  { cat: 'frisdrank', name: 'Sprite blik', price: 149, deposit: 15, unit: '330 ml', size: [330, 'ml'], points: 2, tags: ['sprite', 'citroen', 'frisdrank'], code: '5449000014535', desc: 'Frisse frisdrank met citroen- en limoensmaak.' },
  { cat: 'frisdrank', name: 'Pepsi Max blik', price: 139, deposit: 15, unit: '330 ml', size: [330, 'ml'], points: 2, tags: ['pepsi', 'cola', 'suikervrij'], code: '5352201085368', desc: 'Maximale colasmaak, zonder suiker.' },
  { cat: 'frisdrank', name: 'Lipton Ice Tea Sparkling blik', price: 149, deposit: 15, unit: '330 ml', size: [330, 'ml'], points: 2, tags: ['ijsthee', 'lipton'], code: '8711327574557', desc: 'De originele bruisende ijsthee van Lipton.' },
  { cat: 'frisdrank', name: 'Fuze Tea Peach Hibiscus', price: 219, deposit: 15, unit: '500 ml', size: [500, 'ml'], points: 3, isNew: true, tags: ['ijsthee', 'fuze tea', 'perzik'], code: '5449000236623', desc: 'Niet-bruisende ijsthee met perzik en hibiscus.' },
  { cat: 'frisdrank', name: 'Spa Reine mineraalwater', price: 149, deposit: 15, unit: '500 ml', size: [500, 'ml'], points: 1, tags: ['water', 'spa', 'plat'], code: '5410013128267', desc: 'Natuurlijk mineraalwater zonder koolzuur.' },

  // ── Energy drinks ──
  { cat: 'energy', name: 'Red Bull Energy Drink', price: 229, promo: 189, deposit: 15, unit: '250 ml', size: [250, 'ml'], points: 4, featured: true, tags: ['energy', 'red bull'], code: '90162602', desc: 'Energiedrank met cafeïne en taurine. Hoog cafeïnegehalte: niet aanbevolen voor kinderen en zwangere vrouwen.' },
  { cat: 'energy', name: 'Monster Energy', price: 249, deposit: 15, unit: '500 ml', size: [500, 'ml'], points: 4, tags: ['energy', 'monster'], code: '5060335632302', desc: 'Het grote groene blik. Hoog cafeïnegehalte: niet aanbevolen voor kinderen en zwangere vrouwen.' },
  { cat: 'energy', name: 'Monster Ultra White', price: 249, deposit: 15, unit: '500 ml', size: [500, 'ml'], points: 4, tags: ['energy', 'monster', 'suikervrij'], code: '5061013942980', desc: 'Lichte, suikervrije Monster met citrussmaak. Hoog cafeïnegehalte: niet aanbevolen voor kinderen en zwangere vrouwen.' },
  { cat: 'energy', name: 'Bullit Sugar Free', price: 129, deposit: 15, unit: '250 ml', size: [250, 'ml'], points: 2, tags: ['energy', 'bullit', 'suikervrij'], code: '8728500999922', desc: 'Suikervrije energiedrank van Bullit. Hoog cafeïnegehalte: niet aanbevolen voor kinderen en zwangere vrouwen.' },

  // ── Chips ──
  { cat: 'chips', name: 'Lay’s Naturel', price: 299, unit: '225 g', size: [225, 'g'], points: 5, tags: ['chips', 'lays', 'zout'], code: '8710398159458', desc: 'Dunne, krokante chips met een snufje zout.' },
  { cat: 'chips', name: 'Lay’s Oven Baked Roasted Paprika', price: 279, unit: '150 g', size: [150, 'g'], points: 5, tags: ['chips', 'lays', 'paprika'], code: '8710398160881', desc: 'In de oven gebakken chips met geroosterde paprika. Minder vet dan gewone chips.' },
  { cat: 'chips', name: 'Doritos Nacho Cheese', price: 299, unit: '235 g', size: [235, 'g'], points: 5, featured: true, tags: ['chips', 'doritos', 'nachos', 'tortilla'], code: '0060410054406', desc: 'Tortillachips met een volle kaassmaak.' },
  { cat: 'chips', name: 'Pringles Original', price: 329, promo: 279, unit: '185 g', size: [185, 'g'], points: 5, tags: ['chips', 'pringles'], code: '5053990167807', desc: 'De bekende chips uit de koker, licht gezouten.' },
  { cat: 'chips', name: 'Pringles Paprika klein', price: 179, unit: '70 g', size: [70, 'g'], points: 3, tags: ['chips', 'pringles', 'paprika'], code: '5053990164349', desc: 'Pringles Paprika in een kleine koker, voor onderweg.' },
  { cat: 'chips', name: 'Wokkels Paprika', price: 199, unit: '100 g', size: [100, 'g'], points: 3, tags: ['chips', 'wokkels', 'paprika'], code: '8710398513854', desc: 'De gedraaide klassieker met paprikasmaak.' },
  { cat: 'chips', name: 'Chio Paprika Party Pack', price: 349, unit: '240 g', size: [240, 'g'], points: 6, tags: ['chips', 'chio', 'paprika'], code: '5941445677875', desc: 'Een grote zak paprikachips om te delen.' },
  { cat: 'chips', name: 'Croky Tortilla Chips Paprika', price: 229, unit: '160 g', size: [160, 'g'], points: 4, tags: ['chips', 'tortilla', 'croky', 'paprika'], code: '5414359995613', desc: 'Knapperige tortillachips met paprikasmaak.' },
  { cat: 'chips', name: 'Lay’s Bugles Nacho Cheese', price: 199, unit: '75 g', size: [75, 'g'], points: 3, isNew: true, tags: ['chips', 'bugles', 'kaas'], code: '4062139009879', desc: 'Krokante hoorntjes van mais met nacho-kaassmaak.' },

  // ── Snacks ──
  { cat: 'snacks', name: 'Duyvis Borrelnootjes Provençale', price: 349, unit: '450 g', size: [450, 'g'], points: 5, tags: ['noten', 'borrelnootjes', 'duyvis'], code: '8710398533982', desc: 'Pinda’s in een knapperig jasje met Provençaalse kruiden.' },
  { cat: 'snacks', name: 'TUC Original crackers', price: 149, unit: '100 g', size: [100, 'g'], points: 2, tags: ['crackers', 'tuc'], code: '5410041001204', desc: 'Zoute, krokante crackers. Lekker bij de borrel of gewoon zo.' },
  { cat: 'snacks', name: 'Nibb-it Sticks', price: 99, unit: '22 g', size: [22, 'g'], points: 1, tags: ['nibbit', 'cheetos', 'sticks'], code: '8710398502704', desc: 'Luchtige sticks met de bekende Nibb-it-smaak, in een klein zakje.' },
  { cat: 'snacks', name: 'Oreo Original', price: 99, unit: '55 g', size: [55, 'g'], points: 1, tags: ['koek', 'oreo'], code: '6111031005576', desc: 'Chocoladekoekjes met een vulling van vanillecrème.' },
  { cat: 'snacks', name: 'LU Prince chocolade', price: 249, unit: '300 g', size: [300, 'g'], points: 4, tags: ['koek', 'prince', 'lu', 'chocola'], code: '7622210776266', desc: 'Gevulde koeken met chocoladevulling.' },

  // ── Snoep ──
  { cat: 'snoep', name: 'Mentos Mint', price: 99, unit: '37,5 g', size: [37.5, 'g'], points: 1, tags: ['mentos', 'pepermunt', 'mint'], code: '87317756', desc: 'De klassieke rol Mentos met muntsmaak.' },
  { cat: 'snoep', name: 'Skittles Fruits', price: 129, unit: '38 g', size: [38, 'g'], points: 2, tags: ['skittles', 'fruit'], code: '5000159376655', desc: 'Kauwsnoepjes in vijf fruitsmaken.' },
  { cat: 'snoep', name: 'Katja Apekoppen', price: 229, unit: '255 g', size: [255, 'g'], points: 4, featured: true, tags: ['katja', 'winegums', 'snoep'], code: '8716100202474', desc: 'Zachte snoepjes met een smaakje van banaan en drop.' },
  { cat: 'snoep', name: 'Autodrop Cadillacs', price: 249, unit: '280 g', size: [280, 'g'], points: 4, tags: ['drop', 'autodrop'], code: '8710452400151', desc: 'Zachte autootjes van drop en schuim.' },
  { cat: 'snoep', name: 'Haribo Happy Cola', price: 249, unit: '300 g', size: [300, 'g'], points: 4, tags: ['haribo', 'cola', 'snoep'], code: '3103220009550', desc: 'Fruitgom-flesjes met colasmaak.' },
  { cat: 'snoep', name: 'Venco Kleurendrop', price: 249, unit: '285 g', size: [285, 'g'], points: 4, tags: ['drop', 'venco'], code: '8713800255922', desc: 'Zoete drop met een kleurig suikerlaagje.' },

  // ── Chocolade ──
  { cat: 'chocolade', name: 'Tony’s Chocolonely Melk Hazelnoot', price: 379, promo: 329, unit: '180 g', size: [180, 'g'], points: 6, featured: true, tags: ['chocola', 'tonys', 'hazelnoot'], code: '8717677332175', desc: 'Dikke reep melkchocolade (33%) met hazelnoot.' },
  { cat: 'chocolade', name: 'Twix', price: 119, unit: '50 g', size: [50, 'g'], points: 2, tags: ['chocola', 'twix', 'karamel'], code: '5000159557658', desc: 'Twee koekjes met karamel en melkchocolade.' },
  { cat: 'chocolade', name: 'Snickers', price: 119, unit: '50 g', size: [50, 'g'], points: 2, tags: ['chocola', 'snickers', 'pinda'], code: '5900951311505', desc: 'Pinda’s, karamel en nougat in melkchocolade.' },
  { cat: 'chocolade', name: 'Mars 3-pack', price: 249, unit: '3 × 45 g', size: [135, 'g'], points: 4, tags: ['chocola', 'mars'], code: '5000159561877', desc: 'Drie Mars-repen met nougat en karamel.' },
  { cat: 'chocolade', name: 'KitKat 4 Finger', price: 119, unit: '41,5 g', size: [41.5, 'g'], points: 2, tags: ['chocola', 'kitkat'], code: '6294003532987', desc: 'Knapperige wafels in melkchocolade.' },
  { cat: 'chocolade', name: 'M&M’s Peanut', price: 119, unit: '45 g', size: [45, 'g'], points: 2, tags: ['chocola', 'mms', 'pinda'], code: '40111445', desc: 'Pinda’s in melkchocolade met een kleurig suikerlaagje.' },
  { cat: 'chocolade', name: 'Bounty', price: 119, unit: '57 g', size: [57, 'g'], points: 2, tags: ['chocola', 'bounty', 'kokos'], code: '5000159558280', desc: 'Zachte kokos in melkchocolade.' },

  // ── IJs ──
  { cat: 'ijs', name: 'Ben & Jerry’s Chocolate Fudge Brownie (vegan)', price: 749, promo: 649, unit: '465 ml', size: [465, 'ml'], points: 12, featured: true, tags: ['ijs', 'ben & jerrys', 'vegan'], code: '8711327627086', desc: 'Plantaardig chocolade-ijs met stukjes fudge brownie.' },
  { cat: 'ijs', name: 'Magnum Almond 6 stuks', price: 699, unit: '6 × 100 ml', size: [600, 'ml'], points: 10, tags: ['ijs', 'magnum', 'amandel'], code: '8711327608887', desc: 'Vanille-ijs met een laag melkchocolade en amandelstukjes.' },
  { cat: 'ijs', name: 'Cornetto Classico 6 stuks', price: 649, unit: '6 × 125 ml', size: [750, 'ml'], points: 10, tags: ['ijs', 'cornetto', 'hoorntje'], code: '8711327642836', desc: 'Knapperige hoorntjes met vanille-ijs, chocolade en nootjes.' },

  // ── Zuivel ──
  { cat: 'zuivel', name: 'Arla Biologische halfvolle melk', price: 199, unit: '1 liter', size: [1000, 'ml'], points: 2, tags: ['melk', 'arla', 'bio', 'zuivel'], code: '8718166011021', desc: 'Verse biologische halfvolle melk.' },
  { cat: 'zuivel', name: 'Chocomel Halfvol', price: 279, unit: '1 liter', size: [1000, 'ml'], points: 4, featured: true, tags: ['chocomel', 'chocolademelk'], code: '8712800188339', desc: 'De chocolademelk van Nederland, halfvol.' },
  { cat: 'zuivel', name: 'Campina Vanillevla', price: 229, unit: '1 liter', size: [1000, 'ml'], points: 3, tags: ['vla', 'campina', 'vanille'], code: '8712800001225', desc: 'Romige vanillevla.' },
  { cat: 'zuivel', name: 'Optimel Drinkyoghurt Sinaasappel-Aardbei', price: 249, unit: '1 liter', size: [1000, 'ml'], points: 3, tags: ['yoghurt', 'optimel', 'drinkyoghurt'], code: '8712800187790', desc: 'Drinkyoghurt met 0% vet en een frisse fruitsmaak.' },
  { cat: 'zuivel', name: 'Arla Skyr Aardbei', price: 249, unit: '450 g', size: [450, 'g'], points: 3, isNew: true, tags: ['skyr', 'arla', 'kwark'], code: '4016241050564', desc: 'IJslandse zuivel, rijk aan eiwit, met aardbei.' },
  { cat: 'zuivel', name: 'Fristi Rood Fruit', price: 169, unit: '300 ml', size: [300, 'ml'], points: 2, tags: ['fristi', 'yoghurtdrank'], code: '5410438036000', desc: 'Zuiveldrank met rood fruit.' },

  // ── Broodjes ──
  { cat: 'broodjes', name: 'Pasquier Croissants 8 stuks', price: 349, unit: '8 stuks', size: [320, 'g'], points: 5, tags: ['croissant', 'ontbijt', 'pasquier'], code: '3256540000339', desc: 'Luchtige roomboter­croissants, klaar om te eten of kort op te warmen.' },
  { cat: 'broodjes', name: 'Pasquier Pitch chocolade 8 stuks', price: 349, unit: '8 stuks', size: [300, 'g'], points: 5, tags: ['brioche', 'chocola', 'pasquier'], code: '3256540011281', desc: 'Zachte brioches met een vulling van chocolade.' },
  { cat: 'broodjes', name: 'Milka Choco Croissant', price: 129, unit: '50 g', size: [50, 'g'], points: 2, tags: ['croissant', 'milka', 'chocola'], code: '7622202254178', desc: 'Croissant met een vulling van Milka-chocolade.' },
  { cat: 'broodjes', name: 'Pasquier Pains au chocolat 6 stuks', price: 349, unit: '6 stuks', size: [270, 'g'], points: 5, tags: ['chocoladebroodje', 'pasquier', 'ontbijt'], code: '0640445003022', desc: 'Bladerdeegbroodjes met twee staafjes chocolade.' },
  { cat: 'broodjes', name: 'Schapendonk Saucijzenbroodje', price: 199, unit: '100 g', size: [100, 'g'], points: 3, tags: ['saucijzenbroodje', 'hartig'], code: '00987521', desc: 'Bladerdeeg met gekruid gehakt. Even opwarmen in de oven of airfryer.' },

  // ── Kant-en-klaar ──
  { cat: 'kant-en-klaar', name: 'Dr. Oetker Ristorante Pizza Mozzarella', price: 449, promo: 379, unit: '370 g', size: [370, 'g'], points: 7, featured: true, tags: ['pizza', 'ristorante', 'diepvries'], code: '4001724022398', desc: 'Dunne diepvriespizza met mozzarella en tomaat. In ongeveer 12 minuten klaar.' },
  { cat: 'kant-en-klaar', name: 'Dr. Oetker Ristorante Pizza Salame', price: 449, unit: '320 g', size: [320, 'g'], points: 7, tags: ['pizza', 'ristorante', 'salami', 'diepvries'], code: '4001724038900', desc: 'Dunne diepvriespizza met salami. In ongeveer 12 minuten klaar.' },
  { cat: 'kant-en-klaar', name: 'Unox Cup-a-Soup Kip', price: 199, unit: '3 zakjes', size: [36, 'g'], points: 3, tags: ['soep', 'cup-a-soup', 'unox'], code: '8721317700453', desc: 'Instantsoep met kipsmaak. Heet water erbij en klaar.' },
  { cat: 'kant-en-klaar', name: 'Knorr Pasta Snack Carbonara', price: 199, unit: '1 beker', points: 3, tags: ['pasta', 'knorr', 'snack'], code: '8711327420618', desc: 'Pasta in een beker: water erbij en binnen vijf minuten klaar.' },
  { cat: 'kant-en-klaar', name: 'Unox Rookworst extra mager', price: 349, unit: '375 g', size: [375, 'g'], points: 5, tags: ['rookworst', 'unox'], code: '8720182721198', desc: 'Gerookte worst, al gegaard. Even verwarmen in heet water.' },

  // ── Benodigdheden ──
  { cat: 'benodigdheden', name: 'Duracell Plus AA batterijen 4 stuks', price: 799, unit: '4 stuks', points: 8, featured: true, tags: ['batterij', 'duracell', 'aa'], code: '5000394017641', src: 'products', desc: 'Alkaline AA-batterijen voor afstandsbediening, controller en speelgoed.' },
  { cat: 'benodigdheden', name: 'Page toiletpapier', price: 699, unit: 'voordeelpak', points: 6, tags: ['wc-papier', 'toiletpapier', 'page'], code: '5029053583297', src: 'products', desc: 'Zacht toiletpapier in een voordeelverpakking.' },
  { cat: 'benodigdheden', name: 'Oral-B Pro-Expert tandpasta', price: 349, unit: '75 ml', size: [75, 'ml'], points: 4, tags: ['tandpasta', 'oral-b'], code: '8001090577184', src: 'beauty', desc: 'Tandpasta met fluoride voor sterk glazuur en frisse adem.' },
  { cat: 'benodigdheden', name: 'Colgate Triple Action tandpasta', price: 249, unit: '75 ml', size: [75, 'ml'], points: 3, tags: ['tandpasta', 'colgate'], code: '6281001112013', src: 'beauty', desc: 'Fluoridetandpasta tegen gaatjes, met muntsmaak.' },
  { cat: 'benodigdheden', name: 'Axe Provocation bodyspray', price: 599, unit: '150 ml', size: [150, 'ml'], points: 6, tags: ['deodorant', 'axe', 'deo'], code: '8720181075469', src: 'beauty', desc: 'Deodorant en bodyspray met 48 uur bescherming.' },
  { cat: 'benodigdheden', name: 'BIC Mini aansteker', price: 199, unit: '1 stuk', points: 2, tags: ['aansteker', 'bic'], code: '3086120600051', src: 'products', desc: 'Kleine, betrouwbare wegwerpaansteker.' },
  { cat: 'benodigdheden', name: 'Tempo zakdoekjes box', price: 349, unit: '1 box', points: 3, tags: ['zakdoekjes', 'tempo'], code: '7322541402826', src: 'products', desc: 'Stevige papieren zakdoekjes in een handige box.' },

  // ── Bier (18+) ──
  { cat: 'bier-wijn', name: 'Heineken Pilsener fles', price: 189, deposit: 10, unit: '300 ml', size: [300, 'ml'], points: 2, tags: ['bier', 'heineken', 'pils'], code: '07289149', desc: 'Heineken Premium Pilsener, 5% alc. Alleen voor 18+.' },
  { cat: 'bier-wijn', name: 'Hertog Jan Pilsener fles', price: 179, deposit: 10, unit: '300 ml', size: [300, 'ml'], points: 2, tags: ['bier', 'hertog jan', 'pils'], code: '8710956001151', desc: 'Hertog Jan Pilsener, 5,1% alc. Alleen voor 18+.' },
];

export const BUNDLES: CatalogProduct[] = [
  { cat: 'pakketten', name: 'Filmavond-pakket', price: 1199, unit: '5 producten', points: 25, featured: true, tags: ['pakket', 'film'],
    desc: 'Alles voor een avond op de bank: Lay’s, Pringles, M&M’s, Katja Apekoppen en een liter Coca-Cola.',
    bundle: [['Lay’s Naturel', 1], ['Pringles Original', 1], ['M&M’s Peanut', 1], ['Katja Apekoppen', 1], ['Coca-Cola Original 1 liter', 1]] },
  { cat: 'pakketten', name: 'Gamenacht-pakket', price: 1299, unit: '5 producten', points: 30, tags: ['pakket', 'gamen', 'energy'],
    desc: 'Twee Red Bull, Doritos, Haribo en verse batterijen voor de controller. Game on tot de zon opkomt.',
    bundle: [['Red Bull Energy Drink', 2], ['Doritos Nacho Cheese', 1], ['Haribo Happy Cola', 1], ['Duracell Plus AA batterijen 4 stuks', 1]] },
  { cat: 'pakketten', name: 'Ontbijtredder', price: 999, unit: '4 producten', points: 20, isNew: true, tags: ['pakket', 'ontbijt'],
    desc: 'Vergeten boodschappen te doen? Croissants, melk, Chocomel en skyr voor morgenochtend.',
    bundle: [['Pasquier Croissants 8 stuks', 1], ['Arla Biologische halfvolle melk', 1], ['Chocomel Halfvol', 1], ['Arla Skyr Aardbei', 1]] },
  { cat: 'pakketten', name: 'IJs-feestje', price: 1599, unit: '3 producten', points: 30, tags: ['pakket', 'ijs'],
    desc: 'Ben & Jerry’s, een doos Magnum en een doos Cornetto. Voor als het warm is — of gewoon omdat het kan.',
    bundle: [['Ben & Jerry’s Chocolate Fudge Brownie (vegan)', 1], ['Magnum Almond 6 stuks', 1], ['Cornetto Classico 6 stuks', 1]] },
];

const SITES: Record<Src, string> = { food: 'world.openfoodfacts.org', beauty: 'world.openbeautyfacts.org', products: 'world.openproductsfacts.org' };
const SITE_NAMES: Record<Src, string> = { food: 'Open Food Facts', beauty: 'Open Beauty Facts', products: 'Open Products Facts' };
export const IMAGE_LICENSE = 'CC BY-SA 3.0';

export function credit(p: CatalogProduct) {
  if (!p.code) return { credit: `Samengesteld uit productfoto’s van Open Food Facts-bijdragers`, sourceUrl: '', license: IMAGE_LICENSE };
  const src = p.src ?? 'food';
  return { credit: `Foto: ${SITE_NAMES[src]}-bijdragers (bewerkt)`, sourceUrl: `https://${SITES[src]}/product/${p.code}`, license: IMAGE_LICENSE };
}

const euroComma = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');
export function unitPriceLabel(p: CatalogProduct) {
  if (!p.size) return '';
  const [n, u] = p.size;
  const per = Math.round(((p.promo ?? p.price) / n) * 1000);
  return `€ ${euroComma(per)}/${u === 'ml' ? 'l' : 'kg'}`;
}
