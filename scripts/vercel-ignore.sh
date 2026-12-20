#!/usr/bin/env bash
# Vercel's "ignored build step" (vercel.json `ignoreCommand`): exit 0 skips the
# build, anything else builds. A build is 8 CPU-minutes (2 min x 4 vCPU,
# 2026-11-30), so a release that only moved docs, tests, the TV package or the
# GitHub workflows should not pay for one.
#
# It compares the commit being deployed with the last one that was deployed
# on this branch (VERCEL_GIT_PREVIOUS_SHA) and skips only when every changed
# file is in a folder the site is not built from. When in doubt it builds: no
# previous commit, a commit git cannot find, or any git error.
#
# The list is of what to leave out, not of what to keep, so a new top-level
# folder builds until someone decides it shouldn't. Add to it only what
# `next build` and `prisma generate` never read.
set -u

build() { echo "vercel-ignore: build ($1)"; exit 1; }
skip() { echo "vercel-ignore: skip ($1)"; exit 0; }

prev="${VERCEL_GIT_PREVIOUS_SHA:-}"
[ -n "$prev" ] || build "no earlier deployment to compare with"

# Vercel clones only the last few commits; a batch of merges can leave the
# earlier one outside. Ask for it, and build if it can't be had.
if ! git cat-file -e "${prev}^{commit}" 2>/dev/null; then
  git fetch --quiet --depth=1 origin "$prev" 2>/dev/null || true
  git cat-file -e "${prev}^{commit}" 2>/dev/null || build "can't find $prev"
fi

# The same commit again is a redeploy someone asked for, almost always to
# pick up a changed environment variable (2026-12-16: a new GITHUB_TOKEN was
# skipped as "nothing changed" and the old build kept running without it).
head="$(git rev-parse HEAD 2>/dev/null)" || build "git rev-parse failed"
[ "$prev" != "$head" ] || build "same commit redeployed on purpose"

# A change to this rule builds once, so the new rule is what decides the next
# release and a redeploy can never be stuck behind the old one.
git diff --quiet "$prev" HEAD -- scripts/vercel-ignore.sh vercel.json \
  || build "the skip rule itself changed"

git diff --quiet "$prev" HEAD -- . \
  ':(exclude)docs' \
  ':(exclude)tests' \
  ':(exclude)e2e' \
  ':(exclude)ml' \
  ':(exclude)scripts' \
  ':(exclude)tizen-app' \
  ':(exclude)leaders' \
  ':(exclude).github' \
  ':(exclude).claude' \
  ':(exclude).agents' \
  ':(exclude).superpowers' \
  ':(exclude).husky' \
  ':(exclude,glob)*.md' \
  ':(exclude)DESIGN.json' \
  ':(exclude)LICENSE' \
  ':(exclude)skills-lock.json' \
  ':(exclude).mcp.json' \
  ':(exclude).env.example' \
  ':(exclude)eslint.config.mjs' \
  ':(exclude)playwright.config.ts' \
  ':(exclude)vitest.config.mts' \
  ':(exclude)pytest.ini' \
  ':(exclude)tsconfig.scripts.json'
case $? in
  0) skip "nothing the site is built from changed since $prev" ;;
  1) build "site files changed since $prev" ;;
  *) build "git diff failed" ;;
esac
