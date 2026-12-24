-- Employee write-ups, and "handled" on a guest review (2026-12-22).
-- Additive only: one new table and two nullable columns. Must be live before
-- the code that reads them ships.
ALTER TABLE "OtterRating" ADD COLUMN IF NOT EXISTS "handledAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "handledBy" TEXT;
CREATE TABLE IF NOT EXISTS "WriteUp" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "crewMemberId" TEXT,
    "harriUserId" INTEGER,
    "personName" TEXT NOT NULL,
    "happenedOn" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "reportedBy" TEXT NOT NULL,
    "signedAt" TIMESTAMP(3),
    "signature" TEXT,
    "photoKey" TEXT,
    "attachments" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WriteUp_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "WriteUp_accountId_happenedOn_idx" ON "WriteUp"("accountId", "happenedOn" DESC);
CREATE INDEX IF NOT EXISTS "WriteUp_storeId_idx" ON "WriteUp"("storeId");
CREATE INDEX IF NOT EXISTS "WriteUp_crewMemberId_idx" ON "WriteUp"("crewMemberId");
ALTER TABLE "WriteUp" ADD CONSTRAINT "WriteUp_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WriteUp" ADD CONSTRAINT "WriteUp_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WriteUp" ADD CONSTRAINT "WriteUp_crewMemberId_fkey" FOREIGN KEY ("crewMemberId") REFERENCES "CrewMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;
