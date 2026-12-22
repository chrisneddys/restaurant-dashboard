-- Owner's units and the drink bills read wrong (owner's answers 2026-12-22).
-- DATA ONLY, no schema change. NOT APPLIED until the owner says yes; run it as
-- one transaction, just before shipping the code that reads it, then run the
-- "COGS Refresh" workflow (30 days, force) so booked food cost picks it up.
-- Running it twice changes nothing the second time.
--
--  1. Lettuce: 20 good leaves a head, everywhere (was 15 on bills, 19 on the count list).
--  2. Pickles: a bucket is about 2,700 chips ($36 / 2,700 = 1.3 cents a chip).
--  3. Extra Pickles on the burger: 1.5 chips, no cup or lid. Extra Side of
--     Pickles: 2 chips, a 2 oz cup and a lid.
--  4. Drink and sanitizer bills whose pack was read wrong
--     (src/lib/invoice-drink-packs.ts stops new ones).
--  5. Stored prices for those ingredients, from their newest checked bill.
--  6. Past inventories of lettuce and pickles, worked out again from what was typed.

-- 1 + 2. Sizes -------------------------------------------------------------
UPDATE "CanonicalIngredient" SET "recipeUnitsPerCase" = 240, "updatedAt" = now()
 WHERE id = 'cmo58udyt00283nu9ufwdn6f5' AND "recipeUnitsPerCase" IS DISTINCT FROM 240;
UPDATE "CanonicalIngredient" SET "recipeUnitsPerCase" = 2, "updatedAt" = now()
 WHERE id = 'cmo58ua28000e3nu9qwyo08i7' AND "recipeUnitsPerCase" IS DISTINCT FROM 2;

-- Pickles are billed by the bucket ("EA"); without this a delivery cannot be added up in chips.
UPDATE "CanonicalIngredient" SET "caseUnit" = 'EA', "recipeUnitsPerCase" = 2700, "updatedAt" = now()
 WHERE id = 'cmo6v1w56001hiku9yznqu6k0' AND ("caseUnit", "recipeUnitsPerCase") IS DISTINCT FROM ('EA', 2700::double precision);

UPDATE "IngredientSkuMatch" SET "conversionFactor" = 20
 WHERE "canonicalIngredientId" = 'cmo58udyt00283nu9ufwdn6f5' AND "toUnit" = 'leaf' AND "conversionFactor" <> 20;
-- Boar's Head bills the same bucket (SKU 813) since 2026-12-22 and was linked
-- as "1 EA = 1 EA", which cannot be turned into chips.
UPDATE "IngredientSkuMatch" SET "fromUnit" = 'each', "toUnit" = 'chip', "conversionFactor" = 2700
 WHERE "canonicalIngredientId" = 'cmo6v1w56001hiku9yznqu6k0' AND sku = '813'
   AND ("fromUnit", "toUnit", "conversionFactor") IS DISTINCT FROM ('each', 'chip', 2700::double precision);

UPDATE "CountItem" SET layers = (
    SELECT jsonb_agg(CASE l->>'label'
             WHEN 'Heads' THEN l || '{"qty": 20, "per": 20}'
             WHEN 'Cases' THEN l || '{"per": 240}'
             ELSE l END ORDER BY n)
      FROM jsonb_array_elements(layers::jsonb) WITH ORDINALITY AS t(l, n)), "updatedAt" = now()
 WHERE "canonicalIngredientId" = 'cmo58udyt00283nu9ufwdn6f5';
UPDATE "CountItem" SET layers = (
    SELECT jsonb_agg(CASE l->>'label'
             WHEN 'Buckets' THEN (l - 'unsized') || '{"qty": 2700, "of": "chip", "per": 2700}'
             ELSE l END ORDER BY n)
      FROM jsonb_array_elements(layers::jsonb) WITH ORDINALITY AS t(l, n)), "updatedAt" = now()
 WHERE "canonicalIngredientId" = 'cmo6v1w56001hiku9yznqu6k0';

-- 3. The two pickle recipes ------------------------------------------------
UPDATE "RecipeIngredient" SET quantity = 1.5, "updatedAt" = now() WHERE id = 'cmo72jcgv006asfu9fzic8l4m' AND quantity <> 1.5;
DELETE FROM "RecipeIngredient" WHERE id IN ('cmo72jcix006bsfu96tfsi9wj', 'cmo72jckz006csfu94btc17fu')
   AND "recipeId" = 'cmo6v1ys20022iku9vxlqbpzq';
UPDATE "RecipeIngredient" SET quantity = 2, "updatedAt" = now() WHERE id = 'cmohpw96r000104l41lter3a0' AND quantity <> 2;
INSERT INTO "RecipeIngredient" (id, "recipeId", "canonicalIngredientId", quantity, unit, "updatedAt")
VALUES ('ri_side_pickles_cup_20261222', 'cmohpw95g000004l4gxvu6eor', 'cmo58uljs005a3nu9ksul9kn5', 1, 'each', now()),
       ('ri_side_pickles_lid_20261222', 'cmohpw95g000004l4gxvu6eor', 'cmo58uphn00703nu9i90i7s3t', 1, 'each', now())
ON CONFLICT (id) DO NOTHING;

-- 4. Packs read wrong ------------------------------------------------------
UPDATE "InvoiceLineItem" l SET "packSize" = 24, "unitSize" = 500, "unitSizeUom" = 'ML'
  FROM "Invoice" i
 WHERE i.id = l."invoiceId" AND i."accountId" = 'acc_default_chrisneddys' AND i."vendorName" ILIKE '%sysco%'
   AND l.sku IN ('6316907', '3567725', '7876919') AND l.unit = 'CS'
   AND (l."packSize", l."unitSize", l."unitSizeUom") IN
       ((1, 24.5, 'GAL'), (24, 0.5, 'GAL'), (1, 24500, 'ML'), (6, 2450, 'ML'), (2, 4500, 'ML'), (1, 24, '500'), (1, 24, '500 ML'));
UPDATE "InvoiceLineItem" l SET "packSize" = 1, "unitSize" = 5, "unitSizeUom" = 'GAL'
  FROM "Invoice" i
 WHERE i.id = l."invoiceId" AND i."accountId" = 'acc_default_chrisneddys' AND i."vendorName" ILIKE '%sysco%'
   AND l.sku IN ('4090593', '5006448', '4273546', '5198395') AND l.unit = 'CS'
   AND l."unitSizeUom" = 'GAL' AND l."packSize" * l."unitSize" = 15;
UPDATE "InvoiceLineItem" l SET "packSize" = 2, "unitSize" = 1, "unitSizeUom" = 'GAL'
  FROM "Invoice" i
 WHERE i.id = l."invoiceId" AND i."accountId" = 'acc_default_chrisneddys' AND i."vendorName" ILIKE '%sysco%'
   AND l.sku = '8116788' AND l.unit = 'CS' AND l."unitSizeUom" = 'GAL' AND l."packSize" * l."unitSize" = 21;

-- A pail of pickles read as "PAIL", which has no size, so it could not be priced in chips.
UPDATE "InvoiceLineItem" SET "unitSizeUom" = 'EA'
 WHERE "canonicalIngredientId" = 'cmo6v1w56001hiku9yznqu6k0' AND sku = '813' AND unit = 'EA' AND "unitSizeUom" = 'PAIL';

-- 5. Stored prices ---------------------------------------------------------
WITH factor(id, uom, per) AS (VALUES
  ('cmo58ubc000103nu9yxeujip5', 'ML', 1.0), ('cmo58ubc000103nu9yxeujip5', 'L', 1000.0),
  ('cmo58uebv002e3nu9qynpmra7', 'ML', 1.0), ('cmo58uebv002e3nu9qynpmra7', 'L', 1000.0),
  ('cmo58ul6500543nu9i56jxaiz', 'ML', 1.0), ('cmo58ul6500543nu9i56jxaiz', 'L', 1000.0),
  ('cmo58uhjk003w3nu9cp8e4e1d', 'GAL', 1.0), ('cmo58uc1b001c3nu9sok0uwcv', 'GAL', 1.0),
  ('cmo58uho3003y3nu945lzvpgp', 'GAL', 1.0), ('cmo58ubx6001a3nu9rkduccbq', 'GAL', 1.0),
  ('cmo58ua28000e3nu9qwyo08i7', 'GAL', 1.0), ('cmo58udyt00283nu9ufwdn6f5', 'CT', 20.0)),
newest AS (
  SELECT DISTINCT ON (f.id) f.id,
         l."extendedPrice" / (l.quantity * l."packSize" * l."unitSize" * f.per) AS cost
    FROM factor f
    JOIN "InvoiceLineItem" l ON l."canonicalIngredientId" = f.id AND upper(l."unitSizeUom") = f.uom
    JOIN "Invoice" i ON i.id = l."invoiceId" AND i.status IN ('MATCHED', 'APPROVED') AND i."accountId" = 'acc_default_chrisneddys'
   WHERE l.unit = 'CS' AND l.quantity > 0 AND l."extendedPrice" > 0 AND l."packSize" > 0 AND l."unitSize" > 0
   ORDER BY f.id, i."invoiceDate" DESC NULLS LAST, l.id)
UPDATE "CanonicalIngredient" c SET "costPerRecipeUnit" = n.cost, "costUpdatedAt" = now(), "updatedAt" = now()
  FROM newest n
 WHERE c.id = n.id AND NOT c."costLocked" AND abs(coalesce(c."costPerRecipeUnit", 0) - n.cost) > 1e-9;
UPDATE "CanonicalIngredient" SET "costPerRecipeUnit" = 36.0 / 2700, "costUpdatedAt" = now(), "updatedAt" = now()
 WHERE id = 'cmo6v1w56001hiku9yznqu6k0' AND NOT "costLocked" AND abs("costPerRecipeUnit" - 36.0 / 2700) > 1e-9;

-- 6. Past inventories ------------------------------------------------------
-- "updatedAt" is left alone on purpose: the last line saved is when an
-- inventory was really done (doneAtOf), and moving it would move sales between weeks.
-- Lettuce was typed as cases, heads, trays (early ones: cases, trays). Trays
-- still have no size, so those lines keep their "partial" mark.
UPDATE "StockCountLine" SET
   "qtyInRecipeUnit" = v.q, "nativeQty" = v.q
  FROM (SELECT id, CASE jsonb_array_length(b)
                     WHEN 3 THEN (b->>0)::float * 240 + (b->>1)::float * 20
                     ELSE (b->>0)::float * 240 END AS q
          FROM (SELECT id, breakdown::jsonb->'cmvt3jd2h000707l7uyuu4cfn' AS b FROM "StockCountLine"
                 WHERE "canonicalIngredientId" = 'cmo58udyt00283nu9ufwdn6f5' AND breakdown IS NOT NULL) x
         WHERE jsonb_typeof(b) = 'array') v
 WHERE "StockCountLine".id = v.id AND "StockCountLine"."qtyInRecipeUnit" <> v.q;
-- A pickle line was only buckets, so with a size it is whole again.
UPDATE "StockCountLine" SET
   "qtyInRecipeUnit" = v.n * 2700, "nativeQty" = v.n * 2700, "nativeUnit" = 'chip',
   note = trim(to_char(v.n, 'FM999990.99'), '.') || ' Buckets'
  FROM (SELECT id, (breakdown::jsonb->'cnt_iku9yznqu6k0'->>0)::float AS n FROM "StockCountLine"
         WHERE "canonicalIngredientId" = 'cmo6v1w56001hiku9yznqu6k0' AND breakdown IS NOT NULL) v
 WHERE "StockCountLine".id = v.id AND v.n > 0 AND "StockCountLine"."nativeUnit" = 'partial';
