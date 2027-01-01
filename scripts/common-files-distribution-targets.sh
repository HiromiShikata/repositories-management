#!/usr/bin/env bash
set -uo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: $(basename "$0") <owner>" >&2
  exit 2
fi

OWNER="$1"
ERROR_FILE="$(mktemp)"
trap 'rm -f "$ERROR_FILE"' EXIT
READ_ERROR=0

while IFS= read -r REPOSITORY || [ -n "$REPOSITORY" ]; do
  : >"$ERROR_FILE"
  if VALUE="$(gh api "repos/$OWNER/$REPOSITORY/actions/variables/COMMON_FILES_IN_REPOSITORY" --jq '.value' 2>"$ERROR_FILE")"; then
    if [ "$VALUE" = "true" ]; then
      echo "Skipping $REPOSITORY: COMMON_FILES_IN_REPOSITORY is true" >&2
    else
      printf '%s\n' "$REPOSITORY"
    fi
  elif grep -q 'HTTP 404' "$ERROR_FILE"; then
    printf '%s\n' "$REPOSITORY"
  else
    echo "::error::Skipping $REPOSITORY: could not read COMMON_FILES_IN_REPOSITORY" >&2
    cat "$ERROR_FILE" >&2
    READ_ERROR=1
  fi
done

exit "$READ_ERROR"
