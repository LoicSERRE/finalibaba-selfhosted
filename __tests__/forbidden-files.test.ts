import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// This repository is public: a database dump or an encrypted backup committed
// by mistake would publish someone's finances. .gitignore keeps them out of
// `git add .`, scripts/check-forbidden-files.sh refuses them in the pre-commit
// hook and in CI, and migrations must still get through both.
const SCRIPT = "scripts/check-forbidden-files.sh";
// Absolute paths, the same on the CI runners: a PATH lookup could run anything.
const SH = "/bin/sh";
const GIT = "/usr/bin/git";

function refused(path: string): boolean {
  return spawnSync(SH, [SCRIPT, path], { encoding: "utf8" }).status !== 0;
}

function ignored(path: string): boolean {
  // --no-index: ask the ignore rules alone, tracked or not.
  return spawnSync(GIT, ["check-ignore", "-q", "--no-index", path]).status === 0;
}

const BACKUPS = [
  "finalibaba-backup-2099-01-01T00-00-00.sql.gz.enc",
  "dump.sql",
  "nested/dir/prod.sql.gz",
  "db.dump",
  "old.backup",
  "secret.enc",
  "dataset/export.json",
  "backups/nightly.sql.gz",
];
// Not in .gitignore's patterns: refused by name if they are ever added.
const EXPORTS_AND_KEYS = ["releves/2026.csv", "holdings.xlsx", "bank.ofx", ".env", ".env.production", "sync/.env", "tls/server.key", "cert.pem"];
const MIGRATIONS = [
  "prisma/migrations/20990101000000_example/migration.sql",
  "prisma/rollback/20990101000000_example.down.sql",
];

describe("backups never reach a commit", () => {
  it.each(BACKUPS)("refuses %s", (path) => {
    expect(refused(path)).toBe(true);
  });

  it.each(EXPORTS_AND_KEYS)("refuses %s", (path) => {
    expect(refused(path)).toBe(true);
  });

  it.each([...MIGRATIONS, "backups/.gitkeep", ".env.example", ".env.demo.example", "lib/domain/tax.ts"])("lets %s through", (path) => {
    expect(refused(path)).toBe(false);
  });

  it.each(BACKUPS.filter((p) => !p.startsWith("backups/")))("ignores %s in git add", (path) => {
    expect(ignored(path)).toBe(true);
  });

  it.each(MIGRATIONS)("still adds the migration %s", (path) => {
    expect(ignored(path)).toBe(false);
  });

  it("finds nothing among the files this repository tracks", () => {
    expect(() => execFileSync(SH, [SCRIPT, "--tracked"], { encoding: "utf8" })).not.toThrow();
  });

  // Git quotes and escapes an accented name by default, so the path this
  // script reads ended with a quote and matched no pattern.
  it("sees a staged dump whose name is accented", () => {
    const repo = mkdtempSync(join(tmpdir(), "forbidden-"));
    try {
      const git = (...args: string[]) => execFileSync(GIT, args, { cwd: repo });
      git("init", "-q");
      writeFileSync(join(repo, "relevé.sql"), "");
      git("add", "relevé.sql");
      const run = spawnSync(SH, [resolve(SCRIPT), "--staged"], { cwd: repo, encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("relevé.sql");
    } finally {
      rmSync(repo, { recursive: true });
    }
  });

  it("names the file it refuses", () => {
    const run = spawnSync(SH, [SCRIPT, "ok.ts", "dump.sql"], { encoding: "utf8" });
    expect(run.stderr).toContain("dump.sql");
    expect(run.stderr).not.toContain("ok.ts");
  });
});
