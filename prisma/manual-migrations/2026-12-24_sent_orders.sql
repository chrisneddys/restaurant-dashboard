-- Orders the owner marked as sent on To order (2026-12-24).
-- Additive only: one new table. Must be live before the code that reads it ships.
CREATE TABLE IF NOT EXISTS "SentOrder" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "vendorName" TEXT NOT NULL,
    "lines" JSONB NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdByUserId" TEXT NOT NULL,
    "undoneAt" TIMESTAMP(3),
    CONSTRAINT "SentOrder_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SentOrder_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SentOrder_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SentOrder_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "SentOrder_accountId_sentAt_idx" ON "SentOrder"("accountId", "sentAt");
