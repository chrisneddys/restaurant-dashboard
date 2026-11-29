-- 2026-11-27: delete crew check photos from storage after a set number of days.
-- Additive only. Owner chose 90 days (2026-11-29); the live account is set to 90
-- in the same run (no photo was 90 days old then, so nothing was deleted).
ALTER TABLE "Account" ADD COLUMN IF NOT EXISTS "checkPhotoKeepDays" INTEGER DEFAULT 90;
ALTER TABLE "Account" ALTER COLUMN "checkPhotoKeepDays" SET DEFAULT 90;
ALTER TABLE "CheckMark" ADD COLUMN IF NOT EXISTS "photoPurgedAt" TIMESTAMP(3);
ALTER TABLE "CheckPhoto" ADD COLUMN IF NOT EXISTS "purgedAt" TIMESTAMP(3);
