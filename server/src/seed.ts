// Starter catalogue + configuration so a fresh install is usable immediately.
// Everything seeded here is ordinary data: the owner edits or deletes it in the beheerpaneel.
// The catalogue (real products + licensed packshots with attribution) lives in ./catalog.ts;
// the photos are in server/seed-assets/products and are copied into UPLOAD_DIR.
//
// Usage: npm -w server run seed                      only when the catalogue is empty
//        npm -w server run seed -- --replace-catalog  development only: upsert the starter catalogue, hide
//                                                     products/categories that are not part of it (soft delete,
//                                                     order history stays intact)
import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { one, pool, q, tx, type Db } from './db.js';
import { env } from './env.js';
import { slugify } from './lib/format.js';
import { migrate } from './migrate.js';
import { BUNDLES, CATEGORIES, PRODUCTS, credit, unitPriceLabel, type CatalogProduct } from './catalog.js';
import { saveSettingsSection, DEFAULT_SETTINGS } from './services/settings.js';

const ASSETS = path.resolve(import.meta.dirname, '../seed-assets/products');

async function installImage(p: CatalogProduct) {
  const dir = path.join(env.uploadDir, 'products');
  await mkdir(dir, { recursive: true });
  const file = `${slugify(p.name)}.webp`;
  await copyFile(path.join(ASSETS, file), path.join(dir, file));
  return `/uploads/products/${file}`;
}

async function upsertCatalog(db: Db, replace: boolean) {
  const catIds: Record<string, string> = {};
  for (const [i, c] of CATEGORIES.entries()) {
    const r = await one<any>(`INSERT INTO categories (slug, name, description, color, restriction, sort, active) VALUES ($1,$2,$3,$4,$5,$6,true)
        ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, color = EXCLUDED.color,
          restriction = EXCLUDED.restriction, sort = EXCLUDED.sort, active = true RETURNING id`,
      [c.slug, c.name, c.description, c.color, c.restriction ?? null, i], db);
    catIds[c.slug] = r.id;
  }
  const ids: Record<string, string> = {};
  for (const [i, p] of [...PRODUCTS, ...BUNDLES].entries()) {
    const img = await installImage(p);
    const cr = credit(p);
    const prev = await one<any>(`SELECT price_cents FROM products WHERE slug = $1`, [slugify(p.name)], db);
    const r = await one<any>(`INSERT INTO products (slug, name, description, category_id, price_cents, promo_price_cents, deposit_cents, unit_label, unit_price_label, points,
          image_url, image_credit, image_source_url, image_license, stock, age_restricted, is_bundle, featured, is_new, tags, sort)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
        ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, category_id = EXCLUDED.category_id,
          price_cents = EXCLUDED.price_cents, promo_price_cents = EXCLUDED.promo_price_cents, deposit_cents = EXCLUDED.deposit_cents,
          unit_label = EXCLUDED.unit_label, unit_price_label = EXCLUDED.unit_price_label, points = EXCLUDED.points, image_url = EXCLUDED.image_url,
          image_credit = EXCLUDED.image_credit, image_source_url = EXCLUDED.image_source_url, image_license = EXCLUDED.image_license,
          age_restricted = EXCLUDED.age_restricted, is_bundle = EXCLUDED.is_bundle, featured = EXCLUDED.featured, is_new = EXCLUDED.is_new,
          tags = EXCLUDED.tags, sort = EXCLUDED.sort, available = true, deleted_at = NULL, updated_at = now()
        RETURNING id`,
      [slugify(p.name), p.name, p.desc, catIds[p.cat], p.price, p.promo ?? null, p.deposit ?? 0, p.unit, unitPriceLabel(p), p.points,
        img, cr.credit, cr.sourceUrl, cr.license, p.stock ?? null, p.cat === 'bier-wijn', !!p.bundle, !!p.featured, !!p.isNew, p.tags, i], db);
    ids[p.name] = r.id;
    if (!prev || prev.price_cents !== p.price) await db.query(`INSERT INTO price_history (product_id, price_cents) VALUES ($1,$2)`, [r.id, p.price]);
  }
  for (const b of BUNDLES) {
    await db.query(`DELETE FROM bundle_items WHERE bundle_id = $1`, [ids[b.name]]);
    for (const [name, qty] of b.bundle!) {
      if (!ids[name]) throw new Error(`Pakket ${b.name}: onbekend product ${name}`);
      await db.query(`INSERT INTO bundle_items (bundle_id, product_id, qty) VALUES ($1,$2,$3)`, [ids[b.name], ids[name], qty]);
    }
  }
  if (replace) {
    const keep = Object.values(ids);
    const gone = await db.query(`UPDATE products SET deleted_at = now(), available = false, featured = false WHERE deleted_at IS NULL AND NOT (id = ANY($1::uuid[]))`, [keep]);
    const cats = await db.query(`UPDATE categories SET active = false WHERE active AND NOT (slug = ANY($1::text[]))`, [CATEGORIES.map((c) => c.slug)]);
    // The seeded banner described the old bundle; only touch it while it still has the seeded text.
    await db.query(`UPDATE banners SET subtitle = $1 WHERE cta_href = '/product/filmavond-pakket' AND subtitle = $2`,
      ['Lay’s, Pringles, M&M’s, Katja en een liter cola in één pakket — voor € 11,99.', 'Chips, popcorn, chocola en cola in één pakket — voor € 8,99.']);
    console.log(`Oude catalogus verborgen: ${gone.rowCount} producten, ${cats.rowCount} categorieën (bestelgeschiedenis blijft intact).`);
  }
}

async function main() {
  const replace = process.argv.includes('--replace-catalog');
  if (replace && env.isProd) { console.error('--replace-catalog is alleen bedoeld voor ontwikkelomgevingen.'); process.exit(1); }
  await migrate();
  const n = (await one<{ n: number }>(`SELECT count(*)::int n FROM products WHERE deleted_at IS NULL`))!.n;
  if (n > 0 && !replace) { console.log('Catalogus is niet leeg — seed overgeslagen (gebruik --replace-catalog in ontwikkeling).'); await pool.end(); return; }

  await tx(async (db) => {
    await upsertCatalog(db, replace);
    // Delivery rings around the shop
    if (!(await one(`SELECT 1 FROM delivery_zones`, [], db))) {
      await db.query(`INSERT INTO delivery_zones (name, max_distance_m, fee_cents, min_order_cents, eta_minutes) VALUES
        ('Centrum (tot 2 km)', 2000, 199, 1000, 25), ('Dichtbij (2–4 km)', 4000, 299, 1500, 35), ('Verder weg (4–6 km)', 6000, 399, 2000, 45)`);
    }
    if (!(await one(`SELECT 1 FROM loyalty_rewards`, [], db))) {
      await db.query(`INSERT INTO loyalty_rewards (name, points_cost, discount_cents, sort) VALUES ('€ 5 korting', 100, 500, 1), ('€ 12 korting', 200, 1200, 2), ('€ 35 korting', 500, 3500, 3)`);
    }
    if (!(await one(`SELECT 1 FROM discount_codes`, [], db))) {
      await db.query(`INSERT INTO discount_codes (code, description, kind, value, min_order_cents, first_order_only, max_uses_per_customer) VALUES
        ('WELKOM10', '10% korting op je eerste bestelling', 'percent', 10, 1500, true, 1),
        ('GRATISBEZORGD', 'Gratis bezorging', 'free_delivery', 0, 1500, false, 1)`);
    }
    if (!(await one(`SELECT 1 FROM banners`, [], db))) {
      await db.query(`INSERT INTO banners (title, subtitle, cta_label, cta_href, theme, sort) VALUES
        ('Filmavond? Geregeld.', 'Lay’s, Pringles, M&M’s, Katja en een liter cola in één pakket — voor € 11,99.', 'Bekijk het pakket', '/product/filmavond-pakket', 'vuur', 1),
        ('10% korting op je eerste bestelling', 'Gebruik code WELKOM10 bij het afrekenen (vanaf € 15).', 'Begin met shoppen', '/winkel', 'nacht', 2),
        ('Spaar voor gratis boodschappen', 'Bij elk product zie je hoeveel punten je verdient. 100 punten = € 5 korting.', 'Hoe werkt sparen?', '/spaarpunten', 'gloed', 3)`);
    }
    if (!(await one(`SELECT 1 FROM faqs`, [], db))) {
      await db.query(`INSERT INTO faqs (question, answer, sort) VALUES
        ('Tot hoe laat bezorgen jullie?', 'We bezorgen elke dag vanaf 18:00 tot 04:00, op vrijdag en zaterdag tot 05:00. Een kwartier voor sluiting nemen we de laatste bestellingen aan.', 1),
        ('Hoe snel is mijn bestelling er?', 'Gemiddeld binnen 25 tot 45 minuten, afhankelijk van de afstand. Je ziet de verwachte tijd bij het afrekenen en in je bevestigingsmail.', 2),
        ('Bezorgen jullie ook op mijn adres?', 'Vul je postcode in op de homepage. We laten direct zien of we bij je bezorgen, wat de bezorgkosten zijn en wat het minimale bestelbedrag is.', 3),
        ('Moet ik een account aanmaken?', 'Nee, je kunt ook als gast bestellen. Met een account spaar je wel punten, zie je je bestelgeschiedenis en bestel je sneller opnieuw.', 4),
        ('Hoe werkt sparen?', 'Bij veel producten verdien je spaarpunten. Die worden bijgeschreven zodra je bestelling is bezorgd. Bij het afrekenen wissel je punten in voor korting, bijvoorbeeld 100 punten voor € 5.', 5),
        ('Hoe kan ik betalen?', 'Je betaalt veilig online met iDEAL, creditcard, Apple Pay of Bancontact via onze betaalpartner Mollie.', 6),
        ('Verkopen jullie alcohol of sigaretten?', 'Tabak, e-sigaretten en vapes mogen in Nederland niet online worden verkocht; die verkopen wij dus niet. Alcohol bezorgen we alleen aan mensen van 18 jaar en ouder: de bezorger controleert altijd je identiteitsbewijs.', 7),
        ('Er klopt iets niet met mijn bestelling. Wat nu?', 'Neem binnen 24 uur contact met ons op via het contactformulier, telefoon of WhatsApp. Vermeld je bestelnummer, dan lossen we het snel op.', 8)`);
    }
  });
  await saveSettingsSection('homepage', DEFAULT_SETTINGS.homepage);
  console.log(`Seed klaar: ${PRODUCTS.length} producten, ${BUNDLES.length} pakketten.`);
  void q;
  await pool.end();
}

await main();
