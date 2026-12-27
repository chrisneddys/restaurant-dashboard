-- Days a store closes early (2026-12-26, issue #535).
-- Additive only: one new table. Must be live before the code that reads it is
-- merged, because the nightly forecast runs from main.
CREATE TABLE IF NOT EXISTS "EarlyClose" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "businessDate" DATE NOT NULL,
    "closesAtMin" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EarlyClose_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EarlyClose_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "EarlyClose_storeId_businessDate_key" ON "EarlyClose"("storeId", "businessDate");
