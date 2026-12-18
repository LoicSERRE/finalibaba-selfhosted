#!/bin/sh
# Refuses database dumps, backups and personal data exports in a commit: this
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
    dataset/* | */dataset/* | backups/*) return 0 ;;
    *.sql | *.sql.gz* | *.dump | *.backup | *.enc | *finalibaba-backup*) return 0 ;;
  esac
  return 1
}

list() {
  case "${1:-}" in
    --staged) git diff --cached --name-only --diff-filter=ACMR ;;
    --tracked) git ls-files ;;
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
