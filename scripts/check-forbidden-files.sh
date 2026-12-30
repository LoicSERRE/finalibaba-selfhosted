#!/bin/sh
# Refuses database dumps, backups, personal data exports and key files in a commit: this
# repository is public. Migrations and their rollbacks are the only SQL that
# belongs here. Used by .githooks/pre-commit and by CI.
#
# Usage: check-forbidden-files.sh --staged    the files about to be committed
#        check-forbidden-files.sh --tracked   every file the repository tracks
#        check-forbidden-files.sh PATH...     the paths given
set -eu

forbidden() {
  case "$1" in
    prisma/migrations/*.sql | prisma/rollback/*.sql | backups/.gitkeep) return 1 ;;
    .env.example | .env.*.example) return 1 ;;
    dataset/* | */dataset/* | backups/*) return 0 ;;
    *.sql | *.sql.gz* | *.dump | *.backup | *.enc | *finalibaba-backup*) return 0 ;;
    .env | .env.* | */.env | */.env.* | *.pem | *.key | *.p12 | *.pfx) return 0 ;;
    *.csv | *.xlsx | *.ofx | *.qif) return 0 ;;
  esac
  return 1
}

list() {
  case "${1:-}" in
    # quotepath=off: an accented name otherwise comes out quoted and escaped,
    # and "relev\303\251.sql" ends with a quote, not with .sql.
    --staged) git -c core.quotepath=off diff --cached --name-only --diff-filter=ACMR ;;
    --tracked) git -c core.quotepath=off ls-files ;;
    *) printf '%s\n' "$@" ;;
  esac
}

paths=$(mktemp)
trap 'rm -f "$paths"' EXIT
list "$@" > "$paths"

found=0
while IFS= read -r path; do
  if [ -n "$path" ] && forbidden "$path"; then
    printf 'refused: %s\n' "$path" >&2
    found=1
  fi
done < "$paths"

if [ "$found" -ne 0 ]; then
  echo "A database dump, a backup or a personal data export must never be committed (public repository)." >&2
  echo "Unstage it with: git rm --cached <file>" >&2
  exit 1
fi
