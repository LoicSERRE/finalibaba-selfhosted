# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

> Detailed design notes, incident write-ups and per-release audit results live in `dev-docs/` (see the index at the end). This file keeps only what applies to most tasks; open the matching `dev-docs/` file before touching a feature area.

## What this repo is

`finalibaba-selfhosted` is the **public self-hosted edition** of [Finalibaba](https://github.com/LoicSERRE/Finalibaba), a personal wealth management dashboard. It contains the same core application stripped of personal deployment config, with community-oriented documentation.

**Goal:** anyone should be able to run the app with a single `docker compose up` and a `.env` filled in under 5 minutes.

## Language policy

- **All repo meta** (code comments, README, CLAUDE.md, commit messages, PR descriptions, issue templates) → **English**
- **UI strings** → French by default. English is available via the language switcher (stored in `NEXT_LOCALE` cookie). Add new UI strings to both `messages/fr.json` and `messages/en.json`.
- The private deploy repo (`Finalibaba/`) stays in French - it's personal.

## Relationship with the private repo

**This repo is the application source.** All features, fixes and migrations are written here - never in the private `Finalibaba` repo and synced over. The private repo only carries the production compose file. Production deployments consume published releases: a release is deployed only if its `docker.yml` run succeeded (Trivy scan jobs included) and its attached `digests.json` matches the registry digests of the version tag, which is why the `publish-digests` job of `docker.yml` must keep producing that file, and why the job names `Trivy image scan (app)` and `Trivy image scan (sync)` must not change: deployments look them up by name. Because this repo is public, real exports and personal data never land in tests, commits or PRs.

`scripts/sync-from-upstream.sh` is a leftover from when the flow ran the other way (upstream → here, `rsync --delete`). Don't run it: it would overwrite this repo with an older copy. Its `--exclude` list (`proxy.ts`, `components/layout/sidebar-*.tsx`, `app/api/gocardless/institutions/`, compose files, `.env*.example`, docs, `scripts/`) still shows which files have always been selfhosted-specific.

## Tech stack

- **Framework:** Next.js 16+ (App Router, Server Actions for mutations), React 19+
- **Styling & UI:** Tailwind CSS v4 with CSS custom properties (no config file - tokens in `globals.css`)
- **Database:** PostgreSQL via Prisma ORM - client generated to `app/generated/prisma`
- **Charts:** Recharts
- **Icons:** `lucide-react`
- **Sync service:** Python FastAPI + APScheduler (optional - runs without bank credentials)

> Always append `@latest` when installing packages.

## Development commands

pnpm only (version pinned by `packageManager`, resolved via corepack).

```bash
pnpm dev                                   # Dev server, http://localhost:3000
NODE_ENV=production pnpm run build         # Prod build = the type-check (NODE_ENV=production REQUIRED)
pnpm run lint                              # ESLint (includes eslint-plugin-sonarjs)
pnpm test                                  # Vitest, everything under __tests__/
pnpm test __tests__/alerts.test.ts         # Single file
pnpm test -t "name substring"              # Filter by test name (no `--`: pnpm forwards it and vitest then ignores -t)
pnpm run test:coverage                     # Coverage - trust the json-summary, not the terminal table
pnpm run verify                            # lint + prod build + test:coverage (run before any commit)
```

Local DB (credentials fixed in `docker-compose.dev.yml`):
```bash
docker compose -f docker-compose.dev.yml up -d
# DATABASE_URL=postgresql://appuser:devpassword@localhost:5432/finalibaba
pnpm exec prisma migrate deploy           # first time only
pnpm run db:seed:demo                     # optional - WIPES data, seeds fictional accounts
SEED_MULTIUSER_PASSWORD=<8+ chars> pnpm run db:seed:multiuser   # optional, additive: a member + co-ownership + grant
```

Prisma: `pnpm run db:migrate --name <name>` (create + apply), `pnpm exec prisma generate` (after schema edits; also runs on `postinstall`), `db:seed` (reference institutions), `db:push`, `db:studio`. Never squash migrations - it breaks every existing install with P3018 (see `dev-docs/platform.md`).

Production: `cp .env.example .env && docker compose up -d`. `pnpm run docker:dev` actually runs the default `docker-compose.yml`; `docker:prod`/`docker:prod:stop` are BROKEN (no `docker-compose.prod.yml` here). Isolated demo instance: `docker-compose.demo.yml` + `.env.demo.example` (usage in the file header).

Python sync service (`sync/`): commands and rules in `.claude/rules/sync-service.md` (loaded automatically when touching `sync/`).

Vitest only collects `__tests__/**/*.test.ts(x)` (`vitest.config.ts`): a test file anywhere else never runs. `__tests__/setup-env.ts` gives every file an `ENCRYPTION_KEY`. Component-rendering tests are opt-in per file with `// @vitest-environment happy-dom` on line 1. Mock `useTranslations` so it ECHOES interpolation values, never `(key) => key`. Testing detail and known coverage gaps: `dev-docs/testing.md`.

## Before committing

Run the `verify-commit` skill: the full pre-commit pipeline that mirrors `ci.yml` (`pnpm run verify`, plus sync, Prisma, SonarQube and audit steps when those areas changed). Release boundaries: `release-audit` skill.

This repo is public: `scripts/check-forbidden-files.sh` refuses database dumps, backups and `dataset/` in the pre-commit hook (`git config core.hooksPath .githooks`, once per clone) and in CI. `.gitignore` ignores every `*.sql` except `prisma/migrations/` and `prisma/rollback/`: a new SQL file elsewhere needs its own exception in both.

## Architecture

### File layout

```
app/                  Next.js App Router pages and Server Actions - routing is tied to this
                      folder by framework convention, so it's the one place that can't be
                      reorganized by technical concern (DB/API/front) without breaking routes
  api/                Route Handlers - sync->app callbacks (alerts/check, investments/snapshot-balances,
                      transactions/auto-categorize, realtime/notify), realtime/stream (SSE), health,
                      set-locale/set-theme, backup, my-data and ledger CSV exports (export/transactions -
                      never under the auth-exempt api/transactions/), GoCardless connect/callback, and
                      the versioned public REST API (v1/*, see `dev-docs/multi-user-and-security.md`)
                      - everything else in this tree is a page (plus icon/manifest routes)
  generated/prisma/   Prisma client (generated - do not edit)
  globals.css         Design tokens + Tailwind base (dark palette + opt-in light override)
  global-error.tsx    Global error boundary (client component, force-dynamic)
  site.webmanifest/   PWA manifest as a Route Handler, NOT the app/manifest.ts file
                      convention - it has to carry crossOrigin="use-credentials", which the
                      convention's auto-linked tag cannot (see `dev-docs/sync-service.md`)
components/          Grouped by feature domain, mirroring the app/ route it belongs to
  ui/                Radix UI primitive wrappers - button.tsx, dialog.tsx, input.tsx
  accounts/          Accounts list page (tabs, add/update/delete dialogs)
  account-detail/    Single-account page (holdings, sales, CSV import, rebalancing)
  analytics/         /analytics page sections
  recurring/         /recurring page (add/toggle dialogs, cashflow chart, suggestions)
  income/            /income page
  budgets/           /budgets page (categories, uncategorized-spend grouping)
  transactions/      /transactions page (global cross-account ledger filters)
  settings/          /settings page (institutions, sync status, backup/restore, i18n)
  companies/         /companies/[id] page + the Accounts page's companies section (cap table editor, create dialog)
  dashboard/         Dashboard-only pieces (/ page) - dashboard-loading.tsx is the one exception, reused by app/shared/[token]/loading.tsx since that route renders the same DashboardView shape
  layout/            App shell rendered on every page - sidebar, auto-sync bootstrap, command palette
  auth/              Login form (signIn/signOut are dynamically imported where needed, no SessionProvider)
  shared/            Used by 2+ domains above - charts, exports, generic dialogs/buttons
lib/
  actions/            Server Actions (all DB mutations go here)
  db/                 prisma.ts - singleton PrismaClient via @prisma/adapter-pg + pg Pool
  services/           Server-only modules with I/O: external API clients (gocardless.ts,
                      exchange-rate.ts, yahoo-finance.ts) plus DB-backed services (audit-log,
                      rate-limit, api-auth, internal-auth, alerts/, notifications, realtime-bus).
                      Logic that needs a `userId` parameter lives here, not in a "use server" file
  domain/             Pure business logic (no I/O): tax.ts, loan.ts, recurring.ts, csv-import.ts,
                      analytics.ts, dashboard.ts, account-detail.ts, accounts-page.ts,
                      institutions.ts (bank/broker name → favicon domain mapping)
  utils/              Generic helpers: format.ts, palette.ts, markdown-export.ts
  auth.ts             NextAuth config (login throttling via lib/services/rate-limit.ts)
messages/
  fr.json             French UI strings (default locale)
  en.json             English UI strings
i18n/
  request.ts          next-intl locale detection (cookie → Accept-Language → DEFAULT_LOCALE)
prisma/
  schema.prisma       Data model
  migrations/         Applied migrations
  seed.ts             Institution seed data
prisma.config.ts      Prisma config (schema path, migrations path, DB URL from env)
sync/                 Python FastAPI service (optional bank sync)
  main.py             APScheduler entry point + credential guards
  db.py               Shared PostgreSQL helpers
  sync_lcl.py         LCL (FR) via Woob (hardcoded module)
  sync_tr.py          Trade Republic via pytr
  sync_tr_realtime.py Optional persistent listeners (TR_REALTIME_ENABLED), one
                      per Trade Republic connection - see `dev-docs/sync-service.md`
  sync_woob.py        Generic Woob runner for user-configured institutions
  setup_lcl.py        Interactive first-time LCL setup
  setup_tr.py         Interactive first-time Trade Republic setup
public/               Static assets - sw.js (service worker, see `dev-docs/platform.md`) is the one file here that isn't just an image/icon
proxy.ts              Next.js middleware (root) - auth bypass + demo POST-blocking
```

Also in `sync/`: `setup_woob.py` / `setup_tr_institution.py` (per-institution interactive setup), `woob_config.py` (extra module fields beyond login/password, e.g. the Crédit Agricole region), `woob_errors.py` (ordered Woob exception classification), `crypto_at_rest.py` (Python mirror of `lib/domain/crypto-at-rest.ts`), `fx.py` (daily exchange rates, mirror of `lib/services/exchange-rate.ts`, same `ExchangeRate` table), `setup_locks.py`, `realtime_supervisor.py`, `workers.py` (shared worker pool for every blocking job), `redaction.py` (masks bank credentials in logs and `SyncLog`), `sync_activity.py` (in-process "sync running" tracking behind the badge), `sync_tr_timeline.py` / `tr_positions.py` (split out of `sync_tr.py`), `woob_patches.py` (local fixes to downloaded Woob modules, applied right after install), `woob_loans.py` (loan detection from Woob's own typing, never the label - shared by `sync_woob.py` and `sync_lcl.py`), `bank-capabilities.json` (committed baseline that `scripts/audit-bank-modules.py --check` diffs against in CI). `scripts/` holds operator tools (backup/restore, dry-run-by-default data fixes, `audit-bank-modules.py`, the obsolete `sync-from-upstream.sh`) and `scripts/ui-audit/run.sh [out-dir]`: a throwaway seeded instance plus Playwright in Docker, writing `report.json` (overflow, small touch targets, axe WCAG AA, console/hydration errors per page × viewport × theme) and screenshots - nothing is added as a project dependency.

### Rules that span many files

Each of these was learned from a real incident; the linked doc has the story.

- **Multi-user, one owner row** (`dev-docs/multi-user-and-security.md`). A fixed `OWNER_USER_ID` row always exists; with `AUTH_ENABLED` unset everything resolves to it, so there is no `userId | null` branching anywhere. Account sets in `lib/auth-context.ts`: `baseAccountIds(userId)` (own + co-owned, company accounts excluded) is the only set allowed to back net worth and derived artifacts (share links, API keys, alerts, exports); `writableAccountIds` adds the accounts of companies the user manages, for batch mutations only (counting it in a figure would show a company at 100 % instead of the user's share); `accountPools` splits that by patrimony for passes that pair accounts (internal transfers, history-based categorization) - a person→company transfer is never internal. `viewAccountIds`/`getViewContext()` are for page **reads** only and include read-only portfolio grants. Mutations never use the view context. A company is never a `User` (`dev-docs/companies.md`).
- **Server Actions are public endpoints.** Guard every mutation with `assertOwned`/`assertAccountWritable`/`assert*Eligible` even if the UI hides the button. Never export a `"use server"` function that takes a `userId` parameter - it is an impersonation primitive (move such logic to a plain `lib/services/` module). `assertOwned` throws the same "Not found." for missing and foreign rows.
- **A failed identity lookup must deny or narrow, never widen** (e.g. `DeletedSessionUserError` instead of falling back to the owner). Never give a "can be asked about a user" function an owner-shaped default.
- **Expected Server Action failures are returned, not thrown** - production replaces thrown messages with an opaque digest. Return `{ ok: false, error: "<stable_key>" }` and translate in the UI; authorization failures still throw.
- **Transaction queries**: wrap `where` clauses in `excludeInternalTransfers` / `excludeFromBudgetTotals` (and the `*OnSplit` variants) from `lib/domain/transaction-filters.ts`. `categoryId: null` means uncategorized *or* split - add `splits: { none: {} }` where it matters. Beware SQL three-valued logic: a bare `NOT` on a nullable column excludes NULLs too.
- **Money**: integer cents as `BigInt`, `Decimal.js` arithmetic, `lib/utils/format.ts` helpers. Never pass `BigInt` across the RSC boundary. Imported/manual dates are stored at noon UTC (`${date}T12:00:00.000Z`).
- **Currencies** (`dev-docs/currencies.md`): every `*Cents` column is in the instance's base currency - EUR unless set at install, stored in `InstanceConfig` and read with `baseCurrency()` (`lib/utils/base-currency.ts`); never write `"EUR"` or a literal "€" for a figure, use `formatCurrency`/`baseSymbol()`. An account's own figures live in `nativeBalanceCents`/`nativeAmountCents` + `fxRate` beside it, and every account is created in the base. Any new balance or transaction writer goes through `balanceColumns`/`amountColumns` (`lib/domain/currency.ts`) or `sync/fx.py`, converts at the rate of the day the value describes, and refuses the write when there is no rate. Dedup and "unchanged" checks compare native figures, never converted ones (a rate move would otherwise duplicate history).
- **Revalidation**: mutating actions must revalidate something; use the helpers in `lib/actions/revalidate.ts` (surface map in `lib/domain/revalidation-surfaces.ts`, pinned by its test).
- **Verification habit**: a check that reports "clean" or a number must first be made to fail on purpose (break the property, assert a patch applied, compare against a known-bad input). Assert on structure, not on UI strings - `NextIntlClientProvider` inlines the whole messages JSON, so every label "appears" in every page's HTML; read the hydrated DOM.

### Net worth calculation

**Gross = fiat balances + holdings market value + real estate/automobile manualValueCents**
**Net = Gross − liabilityCents − loan remaining capital − latent taxes**

Latent tax rate: per-account via `getAccountTaxRate()` - see `dev-docs/investments-and-tax.md`. `UserSettings`'s PEA/CTO/Crypto rates (Settings → Fiscalité) are only the defaults suggested when creating a new account.

### Server vs Client boundary

- All Prisma queries and third-party API calls **must** live in Server Components or Server Actions.
- Always import `prisma` from `@/lib/db/prisma`, never instantiate `PrismaClient` directly (Prisma 7 + `@prisma/adapter-pg`, details in `.claude/rules/prisma.md`).
- Chart and interactive UI components are `"use client"`. Pass pre-fetched data as props.

### Amounts & precision

All monetary values stored as **integer cents** (`BigInt`). Arithmetic via `Decimal.js`. Use helpers from `lib/utils/format.ts` for conversion and display (do not inline formatting logic). Institution logos are fetched at runtime via Google Favicons using domain mappings in `lib/domain/institutions.ts` - add new institutions there, not inline.

## Area-specific rules

`.claude/rules/` holds rules that load only when matching files are read or edited: `prisma.md` (client, schema, migrations), `sync-service.md` (Python service and the endpoints it calls), `encryption-at-rest.md` (`enc:v1:` values in TS and Python), `middleware.md` (`proxy.ts` auth gating), `ui.md` (`amount` class, undoable deletions, `<main>` overflow, client dates, design tokens).

## This is NOT the Next.js you know

This version has breaking changes: APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.

(Next 16.4's `next dev` manages this kind of block in `AGENTS.md` only, never in this file - see `node_modules/next/dist/server/lib/generate-agent-files.js`.)

## dev-docs/ index

Selfhosted-only.

| File | Covers |
|---|---|
| `dev-docs/testing.md` | Vitest scope, rendering-test spike, accepted coverage gaps |
| `dev-docs/dependencies.md` | pnpm overrides table, audit scope, `allowBuilds` |
| `dev-docs/release-audit.md` | Full pre-commit pipeline and release-boundary audit with every per-version result |
| `dev-docs/data-model.md` | Every Prisma model and its non-obvious columns |
| `dev-docs/multi-user-and-security.md` | Multi-user model, sharing, security audits, encryption at rest, hardening, auth/2FA, app-lock, share links, headers, REST API |
| `dev-docs/sync-service.md` | Sync modules, Woob setup/2FA/captcha, error classification, bank audit, per-user Trade Republic, real-time listeners, sync cadence |
| `dev-docs/alerts.md` | Alert channels (ntfy/email/Web Push), self-hosted ntfy/mail services, built-in triggers, custom alert rules |
| `dev-docs/transactions-and-budgets.md` | CSV import, recurring, manual entries, ledger, rollover, splits, auto-categorization, internal transfers, income |
| `dev-docs/investments-and-tax.md` | Tax treatment & country presets, realized gains, benchmarks, sector exposure, rebalancing, multi-currency, goals, projection, history charts |
| `dev-docs/currencies.md` | Multi-currency design: accounts in another currency (native + EUR columns, `ExchangeRate`), the planned base-currency step |
| `dev-docs/companies.md` | Companies (SCI first): design, data model, access rules, valuation (ANR, art. 669 usufruct), dated cap tables, IS tax |
| `dev-docs/platform.md` | PWA/service worker, i18n, light theme, demo mode, GoCardless, revalidation, backup/restore, container hardening, CI gates, migrations |
