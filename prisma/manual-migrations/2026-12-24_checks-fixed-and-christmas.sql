-- Store checks: "Still to fix" on History, and Christmas hours on Checklists.
-- Additive only: two nullable columns on CheckMark, three on CheckTemplate
-- (constant default, so no table rewrite).
ALTER TABLE "CheckMark" ADD COLUMN IF NOT EXISTS "fixedAt" TIMESTAMP(3);
ALTER TABLE "CheckMark" ADD COLUMN IF NOT EXISTS "fixedBy" TEXT;
ALTER TABLE "CheckTemplate" ADD COLUMN IF NOT EXISTS "christmasOff" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CheckTemplate" ADD COLUMN IF NOT EXISTS "christmasOpensMin" INTEGER;
ALTER TABLE "CheckTemplate" ADD COLUMN IF NOT EXISTS "christmasDueMin" INTEGER;
