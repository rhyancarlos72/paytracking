-- O mesmo produto pode estar em mais de um pixel (ex.: um pixel por país ou por página de vendas).
-- A compra vai para o pixel da página que o comprador visitou (último pixel visto da identidade);
-- sem essa pista, para o pixel padrão da integração e, por fim, o primeiro cadastrado.
ALTER TABLE pixel_products DROP CONSTRAINT IF EXISTS pixel_products_pkey;
ALTER TABLE pixel_products ADD PRIMARY KEY (org_id, pixel_id, product_id);
CREATE INDEX IF NOT EXISTS pixel_products_product_idx ON pixel_products(org_id, product_id);

ALTER TABLE visitor_identities ADD COLUMN IF NOT EXISTS last_pixel_id uuid REFERENCES pixels(id) ON DELETE SET NULL;
