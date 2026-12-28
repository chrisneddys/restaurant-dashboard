-- House sauce as one item: bags, bottles and filled cups (owner, 2026-12-28:
-- all three stores fill the cups from the bags).
-- DATA ONLY, no schema change. NOT APPLIED until the owner says yes.
-- Order: ship the code first (it allows five boxes on an item and changes
-- nothing until this runs), then run this as one transaction while no
-- inventory is open, then the "COGS Refresh" workflow (force).
-- Running it twice changes nothing the second time.
--
-- Set the cup bucket's size first (cups in a full one x 1.52 oz). Without it,
-- every inventory with a bucket on it reads "can't tell", and To order falls
-- back to an older inventory. With it, put the number in step 1 and step 4.
-- Before running, also check that no StockTransfer or InventoryAdjustment is
-- on the cups (none on 2026-12-28): step 4 does not carry those over.
--
--  1. House sauce gets two more boxes: cup buckets and cases of bought cups.
--  2. "House sauce cups" comes off the inventory list. The ingredient, its
--     bills and its price stay.
--  3. Extra sauce uses 1.52 oz of house sauce (the owner's weighing,
--     2026-12-09), an empty 2 oz cup and a lid, not a bought $0.67 cup.
--  4. Past inventories: each cup line is added into the sauce line beside it.

-- 1. Boxes. A bucket has no size until a full one is counted: cups x 1.52 oz.
UPDATE "CountItem" SET "updatedAt" = now(), layers = layers::jsonb || '[
    {"label": "Cup buckets", "qty": 0, "of": "oz", "per": 0, "quarters": true, "unsized": true},
    {"label": "Cases of bought cups", "qty": 270, "of": "oz", "per": 270, "quarters": false}]'::jsonb
 WHERE id = 'cmvt3jd1p000507l7xizl2bk5' AND "accountId" = 'acc_default_chrisneddys' AND jsonb_array_length(layers::jsonb) = 3;

-- 2. Off the list.
UPDATE "CountItem" SET active = false, "updatedAt" = now()
 WHERE id = 'cmvt3jd0x000107l7b6xrsy4p' AND "accountId" = 'acc_default_chrisneddys' AND active;

-- 3. The recipe.
UPDATE "RecipeIngredient" SET "canonicalIngredientId" = 'cmo58ukjr004u3nu9uvuixnr2', quantity = 1.52, unit = 'oz',
       notes = 'Filled from the bags at all three stores (owner, 2026-12-28)', "updatedAt" = now()
 WHERE "recipeId" = 'cmm48cpo6000voxu9lafghk62' AND "canonicalIngredientId" = 'cmonujc4l0001rxu9wh7dwatk';
INSERT INTO "RecipeIngredient" (id, "recipeId", "canonicalIngredientId", quantity, unit, "updatedAt")
SELECT v.id, 'cmm48cpo6000voxu9lafghk62', v.ing, 1, 'each', now()
  FROM (VALUES ('ri_extra_sauce_cup_20261228', 'cmo58uljs005a3nu9ksul9kn5'),
               ('ri_extra_sauce_lid_20261228', 'cmo58uphn00703nu9i90i7s3t')) AS v(id, ing)
 WHERE NOT EXISTS (SELECT 1 FROM "RecipeIngredient" r
                    WHERE r."recipeId" = 'cmm48cpo6000voxu9lafghk62' AND r."canonicalIngredientId" = v.ing);

-- 4. Past inventories. "updatedAt" is left alone: it is when a count was really done.
-- A sauce line was typed as cases, bags, bottles (two early ones: cases,
-- bottles); a cup line as cases, buckets. The estimate beside an old line did
-- not know about cups, so it goes. A sheet line with nothing typed is left.
CREATE TEMP TABLE one_sauce ON COMMIT DROP AS
SELECT id, cup_id, c, l, b, bk, cc, c * 256 + l * 64 + b * 37.9 + cc * 270 AS oz FROM (
  SELECT s.id, k.id AS cup_id, (sv->>0)::float AS c,
         CASE jsonb_array_length(sv) WHEN 3 THEN (sv->>1)::float ELSE 0 END AS l,
         CASE jsonb_array_length(sv) WHEN 3 THEN (sv->>2)::float ELSE (sv->>1)::float END AS b,
         coalesce((kv->>1)::float, 0) AS bk, coalesce((kv->>0)::float, 0) AS cc
    FROM "StockCountLine" s
    JOIN "StockCount" n ON n.id = s."stockCountId"
    JOIN "Store" st ON st.id = n."storeId" AND st."accountId" = 'acc_default_chrisneddys'
    LEFT JOIN "StockCountLine" k ON k."stockCountId" = s."stockCountId" AND k."canonicalIngredientId" = 'cmonujc4l0001rxu9wh7dwatk'
   CROSS JOIN LATERAL (SELECT s.breakdown::jsonb->'cmvt3jd1p000507l7xizl2bk5' AS sv, k.breakdown::jsonb->'cmvt3jd0x000107l7b6xrsy4p' AS kv) v
   WHERE s."canonicalIngredientId" = 'cmo58ukjr004u3nu9uvuixnr2'
     AND jsonb_typeof(sv) = 'array' AND jsonb_array_length(sv) IN (2, 3)
     AND (k.id IS NULL OR (jsonb_typeof(kv) = 'array' AND jsonb_array_length(kv) = 2))) x;

UPDATE "StockCountLine" t SET
   breakdown = jsonb_set(t.breakdown::jsonb, '{cmvt3jd1p000507l7xizl2bk5}', jsonb_build_array(o.c, o.l, o.b, o.bk, o.cc)),
   "qtyInRecipeUnit" = o.oz, "nativeQty" = o.oz,
   "nativeUnit" = CASE WHEN o.bk > 0 THEN 'partial' ELSE 'oz' END,
   "estimatedQtyAtCount" = NULL,
   note = coalesce(nullif(concat_ws(' + ',
            CASE WHEN o.c > 0 THEN o.c || ' Cases of sauce bags' END, CASE WHEN o.l > 0 THEN o.l || ' Loose sauce bags' END,
            CASE WHEN o.b > 0 THEN o.b || ' Sauce bottles' END, CASE WHEN o.bk > 0 THEN o.bk || ' Cup buckets' END,
            CASE WHEN o.cc > 0 THEN o.cc || ' Cases of bought cups' END), ''), '0')
          || CASE WHEN o.bk > 0 THEN ' (' || o.bk || ' Cup buckets not in the total: no size set)' ELSE '' END
  FROM one_sauce o WHERE t.id = o.id;
DELETE FROM "StockCountLine" WHERE id IN (SELECT cup_id FROM one_sauce);
