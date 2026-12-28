-- When a store check was last switched on, or its store opened (2026-12-28, issue #462).
-- Additive only: one empty column. Must be live before the code that reads it ships.
ALTER TABLE "CheckTemplate" ADD COLUMN IF NOT EXISTS "activeSince" TIMESTAMP(3);
