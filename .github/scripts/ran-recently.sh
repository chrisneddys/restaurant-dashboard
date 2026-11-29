#!/usr/bin/env bash
# Gate for a scheduled run that is only a backup for sync-ticker.yml.
#
# The ticker dispatches most jobs on time, and GitHub's own `schedule:` often
# fires the same workflow again minutes or hours later. Each of those late runs
# woke the Neon database (at least 5 minutes of compute) just to find, in the
# database, that the work was already done. This answers from GitHub instead:
# writes run=false to $GITHUB_OUTPUT when a non-scheduled run of this workflow
# (the ticker's dispatch or a manual run) started in the last WINDOW_MIN
# minutes and has not failed. Earlier scheduled runs never count, so if the
# ticker stops, the backup schedule runs every time, as before.
#
# Fails open: any error from gh means run=true.
#
# env: WINDOW_MIN, WORKFLOW_REF (github.workflow_ref), RUN_ID (github.run_id),
#      GH_TOKEN, GH_REPO
set -u
out="${GITHUB_OUTPUT:-/dev/stdout}"
file=${WORKFLOW_REF%@*}
file=${file##*/}
since=$(( $(date +%s) - WINDOW_MIN * 60 ))
if ! recent=$(gh run list --workflow "$file" --limit 30 \
  --json databaseId,createdAt,event,status,conclusion \
  --jq "[.[] | select(.databaseId != ${RUN_ID})
              | select(.event != \"schedule\")
              | select((.createdAt | fromdateiso8601) >= ${since})
              | select(.status != \"completed\" or .conclusion == \"success\")] | length"); then
  echo "::warning::could not list runs of $file; running anyway"
  echo "run=true" >> "$out"
  exit 0
fi
if [ "${recent:-0}" -gt 0 ]; then
  echo "A dispatched run of $file started in the last ${WINDOW_MIN} min; skipping this scheduled backup."
  echo "run=false" >> "$out"
else
  echo "run=true" >> "$out"
fi
