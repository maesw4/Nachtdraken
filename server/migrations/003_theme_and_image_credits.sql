-- Theme preference for signed-in customers (visitors keep theirs in localStorage).
ALTER TABLE users ADD COLUMN theme text CHECK (theme IN ('dark', 'light'));

-- Provenance of product photos (e.g. Open Food Facts, CC BY-SA), shown on the product page.
ALTER TABLE products ADD COLUMN image_credit text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN image_source_url text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN image_license text NOT NULL DEFAULT '';
