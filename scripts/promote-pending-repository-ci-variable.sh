#!/usr/bin/env bash
set -euo pipefail

VARIABLE_NAME="PULL_REQUEST_CHECKS_IN_REPOSITORY_CI"

if [ "$#" -ne 2 ] || ! [[ "$1" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || [ -z "$2" ]; then
  echo "usage: $(basename "$0") <owner>/<repo> <default-branch>" >&2
  exit 2
fi
REPOSITORY="$1"
DEFAULT_BRANCH="$2"

STDERR_FILE="$(mktemp)"
trap 'rm -f "$STDERR_FILE"' EXIT

if VALUE="$(gh api "repos/$REPOSITORY/actions/variables/$VARIABLE_NAME" --jq '.value' 2>"$STDERR_FILE")"; then
  :
elif grep -q 'HTTP 404' "$STDERR_FILE"; then
  exit 0
else
  echo "ERROR: could not read the $VARIABLE_NAME variable of $REPOSITORY" >&2
  cat "$STDERR_FILE" >&2
  exit 1
fi

[ "$VALUE" = "pending" ] || exit 0

if ! CONTEXTS="$(gh api "repos/$REPOSITORY/branches/$DEFAULT_BRANCH/protection/required_status_checks" --jq '.contexts[]')"; then
  exit 1
fi
if ! printf '%s\n' "$CONTEXTS" | grep -Fxq 'ci' || ! printf '%s\n' "$CONTEXTS" | grep -Fxq 'umino-job'; then
  echo "WARNING: leaving the PULL_REQUEST_CHECKS_IN_REPOSITORY_CI variable of $REPOSITORY pending because its required status checks do not contain both ci and umino-job" >&2
  exit 1
fi

if ! gh api --method PATCH "repos/$REPOSITORY/actions/variables/$VARIABLE_NAME" -f value=true; then
  exit 1
fi
if ! VALUE="$(gh api "repos/$REPOSITORY/actions/variables/$VARIABLE_NAME" --jq '.value')"; then
  exit 1
fi
[ "$VALUE" = "true" ] || exit 1
