-- Usage monitoring: four new tables. Additive; nothing existing changes.
-- Applied with `prisma db push` on 2026-11-28. This file is the record.
CREATE TABLE IF NOT EXISTS "UsageHour" (
  "hour" TIMESTAMP(3) NOT NULL,
  "source" TEXT NOT NULL,
  "metric" TEXT NOT NULL,
  "value" DOUBLE PRECISION NOT NULL,
  CONSTRAINT "UsageHour_pkey" PRIMARY KEY ("hour", "source", "metric")
);

CREATE TABLE IF NOT EXISTS "UsageDay" (
  "date" DATE NOT NULL,
  "source" TEXT NOT NULL,
  "metric" TEXT NOT NULL,
  "value" DOUBLE PRECISION NOT NULL,
  CONSTRAINT "UsageDay_pkey" PRIMARY KEY ("date", "source", "metric")
);

CREATE TABLE IF NOT EXISTS "ServiceUsage" (
  "id" TEXT NOT NULL,
  "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "service" TEXT NOT NULL,
  "metric" TEXT NOT NULL,
  "value" DOUBLE PRECISION NOT NULL,
  "ok" BOOLEAN NOT NULL DEFAULT true,
  "note" TEXT,
  CONSTRAINT "ServiceUsage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ServiceUsage_service_metric_capturedAt_idx"
  ON "ServiceUsage"("service", "metric", "capturedAt" DESC);

CREATE TABLE IF NOT EXISTS "ServiceKey" (
  "id" TEXT NOT NULL,
  "service" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "endsAt" DATE,
  "note" TEXT,
  CONSTRAINT "ServiceKey_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ServiceKey_service_label_key" ON "ServiceKey"("service", "label");
