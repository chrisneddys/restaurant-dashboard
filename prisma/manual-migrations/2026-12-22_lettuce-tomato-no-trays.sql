-- Lettuce and tomatoes are counted in unopened cases and heads only (owner 2026-12-22).
-- NOT APPLIED until the owner says yes. Back up the rows first.
-- StockCountLine."updatedAt" is left alone on purpose: it is when a count was
-- really done, and moving it moves sales between weeks.
BEGIN;

-- Past inventories first, while the list still holds the Trays box: drop the
-- trays value from each line typed against today's boxes, and read the line as
-- whole. The amount is unchanged (a tray never had a size, so it added 0).
UPDATE "StockCountLine" l
SET breakdown = jsonb_set(l.breakdown::jsonb, ARRAY[ci.id], (l.breakdown::jsonb -> ci.id) - (jsonb_array_length(ci.layers::jsonb) - 1)),
    "nativeUnit" = i."recipeUnit"
FROM "CountItem" ci JOIN "CanonicalIngredient" i ON i.id = ci."canonicalIngredientId"
WHERE l."canonicalIngredientId" = i.id
  AND i.id IN ('cmo58udyt00283nu9ufwdn6f5', 'cmo58uhax003s3nu992dz4iob')
  AND ci.layers::jsonb -> -1 ->> 'label' = 'Trays'
  AND jsonb_typeof(l.breakdown::jsonb -> ci.id) = 'array'
  AND jsonb_array_length(l.breakdown::jsonb -> ci.id) = jsonb_array_length(ci.layers::jsonb);

-- The count list (and the crew's): no Trays box on these two.
UPDATE "CountItem"
SET layers = layers::jsonb - (jsonb_array_length(layers::jsonb) - 1), "updatedAt" = now()
WHERE "canonicalIngredientId" IN ('cmo58udyt00283nu9ufwdn6f5', 'cmo58uhax003s3nu992dz4iob')
  AND layers::jsonb -> -1 ->> 'label' = 'Trays';

-- Vitco's tomatoes (50 a case) count as tomatoes bought. 0.4406 lb each: the 9 Dec slicer test.
INSERT INTO "IngredientSkuMatch" (id, "ownerId", "accountId", "vendorName", "vendorKey", sku, "canonicalIngredientId", "conversionFactor", "fromUnit", "toUnit", "confirmedBy", "confirmedAt")
SELECT 'sku-vitco-8718-tomato', "ownerId", "accountId", 'Vitco Foodservice', 'vitco foodservice', '8718', id, 0.4406, 'each', 'lb', "ownerId", now()
FROM "CanonicalIngredient" WHERE id = 'cmo58uhax003s3nu992dz4iob'
ON CONFLICT DO NOTHING;

UPDATE "InvoiceLineItem" li
SET "canonicalIngredientId" = 'cmo58uhax003s3nu992dz4iob', "matchSource" = 'sku', "matchedAt" = now()
FROM "Invoice" v
WHERE v.id = li."invoiceId" AND v."accountId" = 'acc_default_chrisneddys' AND v."vendorName" = 'Vitco Foodservice'
  AND li.sku = '8718' AND li."canonicalIngredientId" IS NULL;

-- The 2 cases Hollywood sent Glendale on Dec 20 were saved at 19 leaves a head; a head is 20.
UPDATE "StockTransfer" SET qty = 480
WHERE "canonicalIngredientId" = 'cmo58udyt00283nu9ufwdn6f5' AND qty = 456 AND entered::jsonb -> 'parts' = '[{"qty": 2, "label": "Cases"}]'::jsonb;

COMMIT;
