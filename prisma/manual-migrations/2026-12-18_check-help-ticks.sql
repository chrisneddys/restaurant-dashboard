-- Tickable how-to steps on a store check task: crew tick each step on the
-- list, and the task ticks itself when the last one is ticked. Additive:
-- every existing task stays read-only help (false).
ALTER TABLE "CheckItem" ADD COLUMN IF NOT EXISTS "helpTicks" BOOLEAN NOT NULL DEFAULT false;
