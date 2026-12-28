-- Counted cash (2026-12-28): each drawer from Otter's Cash Management report, and
-- how far off a count may be before the Cash tab says so.
-- Additive only: one new table, one new column with a default. Must be live
-- before the code merges: the Otter sync runs from main, not from release.
CREATE TABLE IF NOT EXISTS "OtterDrawer" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "tillId" TEXT NOT NULL,
    "tillName" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "startCash" DOUBLE PRECISION NOT NULL,
    "cashSales" DOUBLE PRECISION NOT NULL,
    "cashRefunds" DOUBLE PRECISION NOT NULL,
    "paidIn" DOUBLE PRECISION NOT NULL,
    "paidOut" DOUBLE PRECISION NOT NULL,
    "counted" DOUBLE PRECISION,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OtterDrawer_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OtterDrawer_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "OtterDrawer_storeId_tillId_key" ON "OtterDrawer"("storeId", "tillId");
CREATE INDEX IF NOT EXISTS "OtterDrawer_storeId_openedAt_idx" ON "OtterDrawer"("storeId", "openedAt");
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "cashShortLimit" DOUBLE PRECISION NOT NULL DEFAULT 5;
