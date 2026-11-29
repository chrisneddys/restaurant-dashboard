#!/usr/bin/env bash
set -euo pipefail

npx --yes tsx scripts/cron/report-workflow-recovery.ts
