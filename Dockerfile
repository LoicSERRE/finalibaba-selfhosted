# syntax=docker/dockerfile:1
# Pinned explicitly (rather than relying on the local Docker daemon's default
# frontend) so RUN --mount=type=cache below is guaranteed supported - that
# syntax has been stable in the default frontend for a long time on any
# remotely current Docker install, but this removes the ambiguity for free.

# ── deps ───────────────────────────────────────────────────────────────────────
FROM node:26-alpine3.24 AS deps
RUN apk add --no-cache libc6-compat
# Node 26 dropped bundling corepack by default (Node 22 shipped it out of the
# box) - install it explicitly via npm first. corepack's own version doesn't
# affect reproducibility, it's just the installer for the exact pnpm version
# pinned in package.json's "packageManager" field, so every stage (and CI)
# resolves packages identically regardless of which corepack fetched it.
RUN npm install -g corepack@latest && corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# --ignore-scripts: prisma/schema.prisma isn't copied into this stage, so the
# postinstall `prisma generate` would fail here. The builder stage below runs
# its own explicit `prisma generate` once the full source is present.
#
# --mount=type=cache on pnpm's own store (/root/.local/share/pnpm - this
# stage runs as root, confirmed via `pnpm store path` against this exact
# base image + pinned version): a build with a cold local Docker build
# cache (e.g. `docker compose up --build` on a machine that never built
# this image before) previously had to re-fetch the entire ~700-package
# store from the npm registry from scratch on every single attempt, with no
# partial progress kept between retries - confirmed the hard way when a
# real build failed a `pnpm install` this size to a flaky/slow connection
# after downloading 690+ of 700 packages, with nothing to show for it on
# retry. The cache mount persists across builds (unlike a regular image
# layer, which retry-from-scratch invalidates the moment the immediately
# preceding COPY's content differs at all) so a retry - or the next
# dependency bump - only fetches what's new.
RUN --mount=type=cache,id=pnpm-store-deps,target=/root/.local/share/pnpm \
    pnpm install --frozen-lockfile --ignore-scripts

# ── builder ────────────────────────────────────────────────────────────────────
FROM node:26-alpine3.24 AS builder
RUN apk add --no-cache libc6-compat
RUN npm install -g corepack@latest && corepack enable
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Generate Prisma client from schema (no DB connection needed)
RUN pnpm exec prisma generate
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
# Next.js encrypts Server Action closure variables with a key generated fresh
# on every build unless this is set (node_modules/next/dist/docs/01-app/
# 02-guides/self-hosting.md: "Failed to find Server Action" otherwise). Left
# unset here (the default - docker-compose.yml's build.secrets entry degrades
# to empty when the user hasn't set one), a build behaves exactly as before -
# Next falls back to its own random per-build key. Set it (via
# NEXT_SERVER_ACTIONS_ENCRYPTION_KEY in .env, see .env.example) and every
# rebuild reuses the same key instead of invalidating one, which is what a
# real self-hosted report traced back to: a browser tab left open across a
# redeploy got "Failed to find Server Action" on its next Server Action call,
# since the just-rebuilt server could no longer decrypt a closure encrypted
# by the previous build.
#
# A `RUN --mount=type=secret` here rather than the simpler ARG+ENV this
# started as: a real key handed to `docker build` as a plain ARG is baked
# into the image's own layer history, retrievable via `docker history
# --no-trunc` from anyone with the built image - confirmed by
# docker/build-push-action's own SecretsUsedInArgOrEnv linter, then
# confirmed the *fix* actually works this way (both the "value reaches the
# build" and the "history shows nothing" half) with a real build, twice -
# once with the secret unset (env comes through empty, build still
# succeeds), once with it set (value present in the build, absent from
# `docker history --no-trunc` either way). `env=` exposes it as a plain
# environment variable for this RUN only, matching how `pnpm run build`
# already reads it - no on-disk secret file to also avoid leaking.
RUN --mount=type=secret,id=next_server_actions_key,env=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY \
    pnpm run build

# ── runner ─────────────────────────────────────────────────────────────────────
FROM node:26-alpine3.24 AS runner
# postgresql16-client: matches the postgres:16-alpine server exactly - used by
# app/api/backup/route.ts (pg_dump/psql) for in-app backup & restore
#
# The Alpine release is pinned (all three stages) because Alpine 3.25 ships no
# postgresql16-client: the floating node:26-alpine moved to it and broke the
# v2.24.0 image build. A newer client is not a drop-in: pg_dump 17+ writes
# `SET transaction_timeout`, which a 16 server rejects on restore. Move this
# pin together with the postgres image in the compose files, not on its own.
#
# `apk upgrade` runs first, before installing anything else - `node:26-alpine3.24`
# is still a floating tag (node and Alpine patch releases), so its baked-in Alpine package snapshot is only as fresh
# as whenever that tag was last rebuilt upstream, which can lag behind
# Alpine's own live repo by days/weeks. Real incident: the trivy-scan gate on
# the v1.16.0 tag failed on CVE-2026-14456 (libssl3 3.5.7-r0, a HIGH
# unbounded-memory-growth DoS in OpenSSL's QUIC server) even though
# libssl3 3.5.8-r0 - which fixes it - was already available in Alpine's repo
# at build time; nothing in this Dockerfile ever installs libssl3 directly,
# it only ever arrives transitively via the base image. Same root-cause shape
# as the pnpm/tar saga documented in CLAUDE.md's "Container image hardening"
# (a floating/cached dependency source drifting behind a disclosed CVE) - but
# unlike that one, there's no version to bump here since the tag is already
# unpinned, so the durable fix is pulling current packages at every build
# instead of trusting whatever the base image happened to bundle.
RUN apk upgrade --no-cache \
    && npm install -g corepack@latest \
    && corepack enable \
    && apk add --no-cache libc6-compat postgresql16-client
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# Production-only deps (excludes TypeScript, ESLint, Tailwind, @types/* - ~half the size)
COPY --from=builder /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
# Copied here, before the install below, for two reasons: this project's
# own package.json has a root "postinstall": "prisma generate" script that
# pnpm runs on every install unless scripts are ignored, which needs
# schema.prisma to exist to succeed - and prisma/prisma.config.ts are also
# needed at container startup for `prisma migrate deploy` regardless, so
# there's no reason to copy them a second time later in this stage.
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
# Run this install as the "node" user, not root - confirmed the hard way
# that running it as root breaks the container at every single startup, not
# just at build time. `pnpm install` invokes corepack, which fetches and
# caches the pinned pnpm binary into whoever's $HOME it's currently running
# as. As root that's /root/.cache/node/corepack - completely unreadable by
# the "node" user the container actually runs as (USER node below), since
# /root itself isn't traversable by other users. Every container start then
# re-downloaded pnpm from the npm registry from scratch just to run `pnpm
# exec prisma migrate deploy && pnpm start` - this is exactly what killed a
# real deploy (corepack's download got killed mid-fetch, exit 137, most
# likely OOM) instead of starting in the sub-second time a cache hit would
# take. Running the install as node instead makes the cache land under
# /home/node/.cache/node/corepack, exactly where the runtime USER can
# actually read it back - do NOT delete that path below, only pnpm's own
# store.
RUN chown node:node /app
USER node
# pnpm's own content-addressable store (under /home/node/.local/share/pnpm,
# since this whole step runs as node - confirmed empirically against this
# exact base image + pinned pnpm version with `pnpm store path`; a stale
# version of this comment claimed /home/node/.cache/pnpm, which pnpm hasn't
# used as its default store location for a while, so the cleanup below used
# to silently rm -rf a path that no longer existed - a real regression, not
# just a documentation typo, since it meant the 410MB this comment describes
# fixing was quietly back in every image built since whichever pnpm bump
# moved the default) is a package-resolution/dedup cache from installing -
# useful for a *repeated* local install (the --mount=type=cache below is
# exactly that, scoped to the build itself), meaningless once the packages
# are already unpacked into node_modules, and never read at runtime. Left in
# the image layer it's 410MB of npm-registry metadata JSON - which Trivy's
# secret scanner then has to read through on every release scan, slow enough
# (several large multi-MB .jsonl files) to occasionally exceed its 5-minute
# default timeout and abort the whole scan with a generic, hard-to-diagnose
# "context deadline exceeded" failure that looks like a real finding but
# isn't. The cache mount was meant to keep it out of the layer, and it did
# not: pnpm hard-links packages from its store into node_modules, which only
# works within one filesystem, so with the store on a separate cache mount it
# quietly creates a second one at /app/.pnpm-store - on the image's own
# filesystem, in this layer. The v2.12.0 release scan found it there. The
# rm -rf in the same RUN below is what actually removes it; node_modules keeps
# its files, since a hard link outlives the directory entry it was made from.
# (An earlier version of this comment promised that rm -rf "below" while no
# such line existed.)
#
# No --ignore-scripts here (unlike deps/builder, where it's needed because
# schema.prisma isn't copied in yet): this install must run @prisma/engines'
# own postinstall (pnpm-workspace.yaml's allowBuilds already allow-lists it),
# which downloads and chmod +x's the schema-engine binary `prisma migrate
# deploy` needs at container startup - that binary is separate from the
# query engine bundled into app/generated/prisma by the builder stage's own
# `prisma generate`, so copying the generated client here does NOT cover it.
# Skipping this postinstall left every release silently depending on `prisma
# migrate deploy` re-downloading schema-engine over the network on every
# single container start instead of it being baked into the image - fine
# until one such download raced or got interrupted, which surfaced as
# `spawn schema-engine-linux-musl-openssl-3.0.x EACCES` on an otherwise
# healthy deploy (confirmed empirically: the binary was completely absent
# from a published image, and manually re-running @prisma/engines' own
# scripts/postinstall.js on that same image produced a correctly
# permissioned -rwxr-xr-x file).
RUN --mount=type=cache,id=pnpm-store-runner,target=/home/node/.local/share/pnpm,uid=1000,gid=1000 \
    pnpm install --frozen-lockfile --prod \
    && rm -rf /app/.pnpm-store
USER root

# App runtime
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/app/generated ./app/generated
# prisma/ and prisma.config.ts (needed at startup for `prisma migrate
# deploy`) were already copied in above, ahead of the pnpm install step.

# node:26-alpine bundles npm (and its own vendored node_modules) even though
# this project only ever uses pnpm - npm's only real use anywhere in this
# Dockerfile is the one-shot `npm install -g corepack` above (Node 26 no
# longer bundles corepack itself, unlike Node 22), never invoked again after
# that. Trivy flags real CVEs in npm's bundled deps (tar, brace-expansion,
# picomatch, sigstore) on every release scan for code that's genuinely
# unreachable at runtime, not just unlikely to be reached - removing it
# outright once corepack has already pulled the pinned pnpm version is more
# honest than suppressing the finding, and slightly shrinks the image too.
# Drop root before the app runs - node:26-alpine already ships a non-root
# "node" user (uid 1000). node_modules is already node-owned (that RUN step
# above now runs as node itself), but every COPY --from=builder above this
# point defaults to root ownership regardless of the currently active USER -
# this chown -R is what makes .next/public/generated/prisma readable by the
# node user that actually runs the app. The /home/node/.cache/pnpm and
# /tmp/node-compile-cache cleanup (see the pnpm install step above for why
# they're safe to delete) has to happen here as root, not inside that step
# while running as node: /tmp/node-compile-cache also picks up root-owned
# entries from the earlier `npm install -g corepack` step in this same
# stage (same Node version -> same cache directory), and node can't remove
# files it doesn't own - confirmed the hard way, `rm -rf` as node partially
# failed on exactly those root-owned entries.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
           /home/node/.cache/pnpm /tmp/node-compile-cache && \
    chown -R node:node /app
USER node

EXPOSE 3000

# Run migrations then start the app
CMD ["sh", "-c", "pnpm exec prisma migrate deploy && pnpm start"]
