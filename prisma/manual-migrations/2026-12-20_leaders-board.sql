-- 2026-12-20: Stores › Leaders board (who runs each store). Additive: two new tables.
-- Applied to prod with the Neon connector; schema.prisma declares both.
-- CreateTable
CREATE TABLE "LeaderPerson" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "addedByHand" BOOLEAN NOT NULL DEFAULT false,
    "isOwner" BOOLEAN NOT NULL DEFAULT false,
    "storeIds" TEXT[],
    "job" TEXT,
    "scores" JSONB,
    "note" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeaderPerson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeaderSeat" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "slot" INTEGER NOT NULL DEFAULT 0,
    "personKey" TEXT,
    "note" TEXT,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeaderSeat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LeaderPerson_accountId_nameKey_key" ON "LeaderPerson"("accountId", "nameKey");

-- CreateIndex
CREATE UNIQUE INDEX "LeaderSeat_storeId_role_slot_key" ON "LeaderSeat"("storeId", "role", "slot");

-- AddForeignKey
ALTER TABLE "LeaderSeat" ADD CONSTRAINT "LeaderSeat_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Data, applied with the tables on 2026-12-20 at the owner's ask: the three
-- owners marked as owners (Eddy Poghoyan is not in the crew list, so his row
-- is added by hand at all three stores).
INSERT INTO "LeaderPerson" ("id","accountId","nameKey","name","addedByHand","isOwner","storeIds","updatedBy","updatedAt") VALUES
  ('ldp_owner_vardan','acc_default_chrisneddys','vardan vanyan','Vardan Vanyan',false,true,'{}','setup 2026-12-20',now()),
  ('ldp_owner_levon','acc_default_chrisneddys','levon gambaryan','Levon Gambaryan',false,true,'{}','setup 2026-12-20',now()),
  ('ldp_owner_eddy','acc_default_chrisneddys','eddy poghoyan','Eddy Poghoyan',true,true,ARRAY['store-chrisneddys-glendale','cmexd4zia0001jr04ljkdt9na','store-chrisneddys-vannuys'],'setup 2026-12-20',now())
ON CONFLICT DO NOTHING;
