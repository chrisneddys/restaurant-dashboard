#!/usr/bin/env bash
# Stops an automatic ship that would also put a held change live (#456).
#
# `scripts/ship.sh` moves `release` up to all of `main`, so a batch that is
# free to ship takes every pull request merged before it along. This lists the
# pull requests between `release` and `main` and fails when one still carries
# `hold-ship` or `needs-owner-yes`. Run by .github/workflows/auto-ship.yml
# only: `npm run ship` is the owner's own call and is not checked.
#
# Needs GH_TOKEN and GITHUB_REPOSITORY. A failed lookup stops the ship too.
set -euo pipefail

git fetch --quiet origin main release
checked=$(git rev-parse origin/main)

held=""
for sha in $(git rev-list "origin/release..$checked"); do
  found=$(gh api "repos/$GITHUB_REPOSITORY/commits/$sha/pulls" --jq '
    .[] | select(.merged_at != null and .base.ref == "main")
    | select([.labels[].name] | any(. == "hold-ship" or . == "needs-owner-yes"))
    | "#\(.number) \(.title)"')
  [ -n "$found" ] && held+="$found"$'\n'
done

if [ -n "$held" ]; then
  held=$(printf '%s' "$held" | sort -u)
  message="Not shipped: main also holds a change waiting for the owner. Remove its hold-ship or needs-owner-yes label once the owner says yes, then run this workflow again."
  echo "::error title=Ship held::$message"
  echo "$held"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then printf '%s\n\n%s\n' "$message" "$held" >> "$GITHUB_STEP_SUMMARY"; fi
  exit 1
fi
echo "No held change between release and main."
# The ship step sends exactly this commit, not one merged since.
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "sha=$checked" >> "$GITHUB_OUTPUT"; fi
