import { execFileSync, spawnSync } from "node:child_process";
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
const MIGRATIONS = [
  "prisma/migrations/20990101000000_example/migration.sql",
  "prisma/rollback/20990101000000_example.down.sql",
];

describe("backups never reach a commit", () => {
  it.each(BACKUPS)("refuses %s", (path) => {
    expect(refused(path)).toBe(true);
  });

  it.each([...MIGRATIONS, "backups/.gitkeep", "lib/domain/tax.ts"])("lets %s through", (path) => {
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

  it("names the file it refuses", () => {
    const run = spawnSync(SH, [SCRIPT, "ok.ts", "dump.sql"], { encoding: "utf8" });
    expect(run.stderr).toContain("dump.sql");
    expect(run.stderr).not.toContain("ok.ts");
  });
});
