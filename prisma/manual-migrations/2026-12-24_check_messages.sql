-- The conversation inside each store check, and who has read how far (2026-12-24).
-- Additive only: two new tables. Must be live before the code that reads them ships.
CREATE TABLE IF NOT EXISTS "CheckMessage" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "kind" "CheckKind" NOT NULL,
    "businessDate" DATE NOT NULL,
    "fromOwner" BOOLEAN NOT NULL,
    "userId" TEXT,
    "crewMemberId" TEXT,
    "authorName" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "lang" TEXT,
    "translation" TEXT,
    "itemId" TEXT,
    "itemText" TEXT,
    "itemTextEs" TEXT,
    "extra" BOOLEAN NOT NULL DEFAULT false,
    "photoRequired" BOOLEAN NOT NULL DEFAULT false,
    "photoKey" TEXT,
    "photoType" TEXT,
    "photoPurgedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CheckMessage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CheckMessage_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "CheckMessage_storeId_createdAt_idx" ON "CheckMessage"("storeId", "createdAt");
CREATE INDEX IF NOT EXISTS "CheckMessage_storeId_businessDate_kind_idx" ON "CheckMessage"("storeId", "businessDate", "kind");
CREATE TABLE IF NOT EXISTS "CheckMessageRead" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "kind" "CheckKind" NOT NULL,
    "reader" TEXT NOT NULL,
    "readerName" TEXT NOT NULL,
    "seenTo" TIMESTAMP(3) NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CheckMessageRead_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CheckMessageRead_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "CheckMessageRead_storeId_kind_reader_key" ON "CheckMessageRead"("storeId", "kind", "reader");
