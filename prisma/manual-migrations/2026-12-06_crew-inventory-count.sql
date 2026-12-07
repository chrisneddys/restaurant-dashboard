-- Crew can count inventory with their PIN, when the owner switches them on.
-- Both changes only add: a tick-box on each crew member (off for everyone),
-- and who counted on each count (empty on every existing count).
-- Applied to the live database on 2026-12-06 as exactly these statements, in
-- one transaction; `npm run db:drift` read "No difference detected" after.

ALTER TABLE "CrewMember" ADD COLUMN "canCount" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "StockCount" ADD COLUMN "countedByCrewMemberId" TEXT;

ALTER TABLE "StockCount"
  ADD CONSTRAINT "StockCount_countedByCrewMemberId_fkey"
  FOREIGN KEY ("countedByCrewMemberId") REFERENCES "CrewMember"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
