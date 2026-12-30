#!/usr/bin/env bash
# Prints the required status check contexts for one repository's default branch protection, one per line.
# A repository whose PULL_REQUEST_CHECKS_IN_REPOSITORY_CI Actions variable is exactly "true" or "pending"
# requires ci. Every other value and a missing variable keep the existing contexts except for umino-job.
# A repository whose variable cannot be read for a reason other than HTTP 404 is an error.
# Usage: branch-protection-required-contexts.sh <owner>/<repo>
set -uo pipefail

VARIABLE_NAME="PULL_REQUEST_CHECKS_IN_REPOSITORY_CI"
REPOSITORY_CI_CONTEXTS=("ci")

if [ "$#" -ne 1 ] || ! [[ "$1" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "usage: $(basename "$0") <owner>/<repo>" >&2
  exit 2
fi
REPOSITORY="$1"

STDERR_FILE="$(mktemp)"
trap 'rm -f "$STDERR_FILE"' EXIT

if VALUE="$(gh api "repos/$REPOSITORY/actions/variables/$VARIABLE_NAME" --jq '.value // empty' 2>"$STDERR_FILE")"; then
  if [ "$VALUE" = "true" ] || [ "$VALUE" = "pending" ]; then
    printf '%s\n' "${REPOSITORY_CI_CONTEXTS[@]}"
    exit 0
  fi
  if [ -n "${EXISTING_REQUIRED_CONTEXTS:-}" ]; then
    printf '%s\n' "$EXISTING_REQUIRED_CONTEXTS" | grep -Fxv 'umino-job' || true
  fi
  exit 0
fi

if grep -q 'HTTP 404' "$STDERR_FILE"; then
  if [ -n "${EXISTING_REQUIRED_CONTEXTS:-}" ]; then
    printf '%s\n' "$EXISTING_REQUIRED_CONTEXTS" | grep -Fxv 'umino-job' || true
  fi
  exit 0
fi

echo "ERROR: could not read the $VARIABLE_NAME variable of $REPOSITORY" >&2
cat "$STDERR_FILE" >&2
exit 1
