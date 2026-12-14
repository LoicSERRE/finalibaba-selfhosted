---
name: verify-commit
description: Full pre-commit pipeline for this repo, mirroring ci.yml. Use before any commit, push or pull request, and whenever asked to verify that the work is ready.
---

# Pre-commit pipeline

Run cheapest first and stop at the first failure. Full background in `dev-docs/release-audit.md`.

1. `git status` + `git diff --check` (conflict markers, whitespace).
2. `pnpm run verify` (lint + `NODE_ENV=production` build, which is the type check, + `test:coverage`). Pipe with `set -o pipefail`: `pnpm run build | tail` hides a failing exit code.
3. If `sync/` changed: `ruff check sync/` and `cd sync && python -m pytest`.
4. If `prisma/` changed: `prisma migrate deploy` into an EMPTY DB, then `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` (catches data-only migrations that should have changed a default).
5. SonarQube (local, not in CI): quality gate green with **zero new issues**; accepted exceptions are already in `sonar-project.properties`. If SonarQube is not available locally, say so instead of skipping silently.
6. If lockfiles or `sync/requirements.txt` changed: `pnpm audit --prod --audit-level=high` and `pip-audit -r sync/requirements.txt` with the same `--ignore-vuln` flags as `ci.yml` (documented exceptions, reasons in the workflow; `docker.yml` carries the identical list). Read `dev-docs/dependencies.md` before adding or removing a `pnpm-workspace.yaml` override (they are security fixes).

Report one line per step: passed, failed (with the first error), or skipped and why.
