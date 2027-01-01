-- "Not buying for now" on Items & sizes (#582), and the address each bill's
-- email came from. Additive only: one new table, one new column. Must be live
-- before the code merges.
CREATE TABLE IF NOT EXISTS "NotBuying" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "canonicalIngredientId" TEXT NOT NULL,
    "since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "NotBuying_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "NotBuying_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "NotBuying_canonicalIngredientId_fkey" FOREIGN KEY ("canonicalIngredientId") REFERENCES "CanonicalIngredient"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "NotBuying_storeId_canonicalIngredientId_key" ON "NotBuying"("storeId", "canonicalIngredientId");
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "senderEmail" TEXT;

-- The senders read since 2026-12-28 are in the saved reading. Run again after the ship.
UPDATE "Invoice" SET "senderEmail" = "rawExtractionJson"::jsonb->>'emailFrom'
WHERE "senderEmail" IS NULL AND "rawExtractionJson" LIKE '%"emailFrom":"%';
