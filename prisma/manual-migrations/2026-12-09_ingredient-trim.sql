-- Trim tracking: when an ingredient's usable share was measured, what was
-- weighed, and its normal swing. All three columns are nullable with no
-- default, so every existing row reads as "never measured".
-- Additive only. Not yet applied to the live database; applied by hand
-- after the owner approves, then `npm run db:drift` must read
-- "No difference detected".

ALTER TABLE "CanonicalIngredient" ADD COLUMN IF NOT EXISTS "yieldMeasuredAt" TIMESTAMP(3);

ALTER TABLE "CanonicalIngredient" ADD COLUMN IF NOT EXISTS "yieldNote" TEXT;

ALTER TABLE "CanonicalIngredient" ADD COLUMN IF NOT EXISTS "yieldSpread" DOUBLE PRECISION;
