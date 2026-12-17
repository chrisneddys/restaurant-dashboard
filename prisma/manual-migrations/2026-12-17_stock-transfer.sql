-- Moves between stores (owner's ask, 2026-12-17): stock carried from one
-- store to another, and a "Did this move?" question answered No.
-- Both changes only add: two new tables, their indexes and foreign keys.
-- Nothing existing is altered. Safe to run twice: every statement is guarded
-- (IF NOT EXISTS, or a pg_constraint check for the foreign keys).
--
-- These are exactly the statements `prisma db push` creates for the
-- StockTransfer and StockTransferDismissal models in schema.prisma, checked
-- against a local database with `prisma migrate diff` and `\d` on 2026-12-17.
-- Run `npm run db:drift` before applying (it must say "No difference
-- detected" apart from these two tables) and again after (it must say "No
-- difference detected").

BEGIN;

CREATE TABLE IF NOT EXISTS "StockTransfer" (
    "id" TEXT NOT NULL,
    "fromStoreId" TEXT NOT NULL,
    "toStoreId" TEXT NOT NULL,
    "canonicalIngredientId" TEXT NOT NULL,
    "qty" DOUBLE PRECISION NOT NULL,
    "entered" JSONB NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'button',
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockTransfer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "StockTransferDismissal" (
    "id" TEXT NOT NULL,
    "fromStoreId" TEXT NOT NULL,
    "toStoreId" TEXT NOT NULL,
    "canonicalIngredientId" TEXT NOT NULL,
    "weekKey" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockTransferDismissal_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "StockTransfer_fromStoreId_occurredAt_idx" ON "StockTransfer"("fromStoreId", "occurredAt");

CREATE INDEX IF NOT EXISTS "StockTransfer_toStoreId_occurredAt_idx" ON "StockTransfer"("toStoreId", "occurredAt");

CREATE INDEX IF NOT EXISTS "StockTransferDismissal_toStoreId_idx" ON "StockTransferDismissal"("toStoreId");

CREATE UNIQUE INDEX IF NOT EXISTS "StockTransferDismissal_fromStoreId_toStoreId_canonicalIngre_key" ON "StockTransferDismissal"("fromStoreId", "toStoreId", "canonicalIngredientId", "weekKey");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StockTransfer_fromStoreId_fkey') THEN
    ALTER TABLE "StockTransfer" ADD CONSTRAINT "StockTransfer_fromStoreId_fkey" FOREIGN KEY ("fromStoreId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StockTransfer_toStoreId_fkey') THEN
    ALTER TABLE "StockTransfer" ADD CONSTRAINT "StockTransfer_toStoreId_fkey" FOREIGN KEY ("toStoreId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StockTransfer_canonicalIngredientId_fkey') THEN
    ALTER TABLE "StockTransfer" ADD CONSTRAINT "StockTransfer_canonicalIngredientId_fkey" FOREIGN KEY ("canonicalIngredientId") REFERENCES "CanonicalIngredient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StockTransfer_createdByUserId_fkey') THEN
    ALTER TABLE "StockTransfer" ADD CONSTRAINT "StockTransfer_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StockTransferDismissal_fromStoreId_fkey') THEN
    ALTER TABLE "StockTransferDismissal" ADD CONSTRAINT "StockTransferDismissal_fromStoreId_fkey" FOREIGN KEY ("fromStoreId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StockTransferDismissal_toStoreId_fkey') THEN
    ALTER TABLE "StockTransferDismissal" ADD CONSTRAINT "StockTransferDismissal_toStoreId_fkey" FOREIGN KEY ("toStoreId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StockTransferDismissal_canonicalIngredientId_fkey') THEN
    ALTER TABLE "StockTransferDismissal" ADD CONSTRAINT "StockTransferDismissal_canonicalIngredientId_fkey" FOREIGN KEY ("canonicalIngredientId") REFERENCES "CanonicalIngredient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StockTransferDismissal_createdByUserId_fkey') THEN
    ALTER TABLE "StockTransferDismissal" ADD CONSTRAINT "StockTransferDismissal_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

COMMIT;
