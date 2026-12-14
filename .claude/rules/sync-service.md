---
paths:
  - "sync/**"
  - "lib/services/internal-auth.ts"
  - "app/api/**"
  - "lib/domain/sync-ids.ts"
  - "lib/domain/currency.ts"
---

# Python sync service

- **Sync service** (`dev-docs/sync-service.md`): an `Institution` has at most one per-user provider (Woob or Trade Republic credentials). `Account.syncId` is globally unique and its string shape (`woob:<inst>:<id>`, `tr:<inst>:<suffix>`, legacy `lcl:`/`tr:cash`) is owned by `lib/domain/sync-ids.ts` / `sync/db.py` - never match TR ids by prefix. `sync/db.py` writes `userId` explicitly from the institution's owner. App->sync is `SYNC_SERVICE_URL` (Docker-network only); both directions (sync->app: `/api/alerts/check`, `/api/transactions/auto-categorize`, `/api/investments/snapshot-balances`, `/api/realtime/notify`; app->sync: every endpoint but `/health`) carry a bearer token HKDF-derived from `NEXTAUTH_SECRET` (`lib/services/internal-auth.ts` / `sync/internal_auth.py`, pinned to the same value by both test suites) - never the secret itself. Woob's modules and keyrings live in `~/.local/share/woob`, outside every volume, and the container has no TTY: a recreated container starts with no module, so loading goes through `sync_woob.ensure_module_installed`, and the module-signing keyring is pinned into the image by `sync/Dockerfile` (v2.23.1/v2.23.2). Test sync-image changes against a persisted `~/.config/woob` and an empty `~/.local/share/woob`, not a fresh `HOME`.

Python sync service (`sync/`):
```bash
pip install -r sync/requirements.txt -r sync/requirements-dev.txt   # once
ruff check sync/
cd sync && python -m pytest
# Coverage for SonarQube - from the REPO ROOT, otherwise paths don't resolve:
python -m pytest sync/tests -c sync/pytest.ini --cov=sync --cov-report=xml:sync/coverage.xml
```
DB-backed Python tests (e.g. `test_db_ownership.py`) skip unless `DATABASE_URL` is set; that DB needs `pnpm exec prisma migrate deploy` first (Prisma owns the schema - CI does the same).
