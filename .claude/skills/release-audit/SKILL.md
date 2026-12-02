---
name: release-audit
description: Release-boundary audit for this repo (the 7-point audit in dev-docs/release-audit.md). Use when preparing a release, bumping the version, tagging, or when asked for a release audit.
---

# Release audit

The checklist and every previous per-version result live in `dev-docs/release-audit.md`: read it first, it is the source of truth.

1. If the saved dynamic workflow `audit-release` is available, run it with `args = { doc: "dev-docs/release-audit.md", version: "<the version being released>" }`: it runs every check in parallel and returns the real numbers. Otherwise run the checks one by one.
2. The checks cover: layering in both directions, `lizard -w .` + `scripts/lizard-blind-spots.py`, JS and Python coverage, recurring-bug patterns, doc drift, dependency health, and the actual finding counts of every `quality.yml` scanner.
3. Verification habit: a check that reports "clean" or a number must first be made to fail on purpose.
4. Compare each result with the previous version's entry, then propose the new entry for `dev-docs/release-audit.md` (same format as the previous ones). Do not commit unless asked.
