---
paths:
  - "prisma/**"
  - "prisma.config.ts"
  - "lib/db/**"
  - "app/generated/**"
---

# Prisma and migrations

## Prisma client

This project uses **Prisma 7** with the `@prisma/adapter-pg` driver adapter (not the legacy built-in engine). `lib/db/prisma.ts` creates the client via a `pg.Pool` → `PrismaPg` adapter. Always import `prisma` from `@/lib/db/prisma` - never instantiate `PrismaClient` directly. The client is a module-level singleton (cached on `globalThis` in dev to survive HMR).

The client is generated to `app/generated/prisma` (gitignored, never committed). `pnpm install` runs it automatically via the `postinstall` script; re-run `pnpm exec prisma generate` manually after editing `schema.prisma` without reinstalling. In `Dockerfile`, the `deps` and `runner` stages run `pnpm install --frozen-lockfile` with `--ignore-scripts` because `prisma/schema.prisma` isn't copied into those stages yet - the `builder` stage generates the client explicitly once the full source is present.

## Migrations

Create and apply with `pnpm run db:migrate --name <name>`; run `pnpm exec prisma generate` after schema edits. Never squash or rewrite a published migration - it breaks every existing install with P3018 (see `dev-docs/platform.md`).

Before committing a `prisma/` change: `prisma migrate deploy` into an EMPTY DB, then `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` (catches data-only migrations that should have changed a default).
