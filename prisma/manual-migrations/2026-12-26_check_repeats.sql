-- Repeating tasks on a store check (2026-12-26): "every Tuesday", "monthly on the 1st".
-- Additive only: one new table. Must be live before the code that reads it ships.
CREATE TABLE IF NOT EXISTS "CheckRepeat" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "kind" "CheckKind" NOT NULL,
    "text" TEXT NOT NULL,
    "lang" TEXT,
    "translation" TEXT,
    "photoRequired" BOOLEAN NOT NULL DEFAULT false,
    "weekdays" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "monthDay" INTEGER,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CheckRepeat_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CheckRepeat_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "CheckRepeat_storeId_kind_idx" ON "CheckRepeat"("storeId", "kind");
