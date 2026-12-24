#!/usr/bin/env bash
# Put what is on main live: `npm run ship`.
#
# Production is built from the `release` branch, not from `main` (vercel.json
# builds no other branch), so merging to main costs no Vercel build. This
# moves `release` up to `main`, which starts one production build for
# everything merged since the last ship. It only ever moves forward: if
# `release` has a commit main lacks, the push is refused and nothing changes.
set -euo pipefail

git fetch --quiet origin main
git fetch --quiet origin release 2>/dev/null || { echo "There is no release branch on GitHub yet. See CLAUDE.md, \"Going live\"." >&2; exit 1; }

# A caller that checked one exact commit passes it, so a later merge is not taken along.
main=$(git rev-parse --verify "${SHIP_SHA:-origin/main}^{commit}")
live=$(git rev-parse origin/release)
if [ "$main" = "$live" ]; then
  echo "Nothing to ship: release is already at main ($(git rev-parse --short "$main"))."
  exit 0
fi

echo "Shipping $(git rev-list --count "$live..$main") commit(s):"
git log --oneline "$live..$main"
git push origin "$main:refs/heads/release"
echo "Pushed. Vercel is building production now (skipped by itself if only docs, tests or scripts changed)."
