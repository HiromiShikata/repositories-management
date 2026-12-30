#!/usr/bin/env bash
# Prints the required status check contexts for one repository's default branch protection, one per line.
# A repository whose PULL_REQUEST_CHECKS_IN_REPOSITORY_CI Actions variable is exactly "true" or "pending"
# requires ci. Every other value and a missing variable keep the existing contexts except for umino-job.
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

print_existing_contexts_without_umino_job() {
  if [ -n "${EXISTING_REQUIRED_CONTEXTS:-}" ]; then
    printf '%s\n' "$EXISTING_REQUIRED_CONTEXTS" | grep -Fxv 'umino-job' || true
  fi
}

notice_if_no_contexts_remain() {
  if [ -z "${EXISTING_REQUIRED_CONTEXTS:-}" ]; then
    echo "NOTICE: $REPOSITORY requires no status check and keeps none; its branch protection is left unchanged" >&2
    return 3
  fi
  return 0
}

if VALUE="$(gh api "repos/$REPOSITORY/actions/variables/$VARIABLE_NAME" --jq '.value // empty' 2>"$STDERR_FILE")"; then
  if [ "$VALUE" = "true" ] || [ "$VALUE" = "pending" ]; then
    printf '%s\n' "${REPOSITORY_CI_CONTEXTS[@]}"
    exit 0
  fi
  print_existing_contexts_without_umino_job
  notice_if_no_contexts_remain
  exit $?
fi

if grep -q 'HTTP 404' "$STDERR_FILE"; then
  print_existing_contexts_without_umino_job
  notice_if_no_contexts_remain
  exit $?
fi

if printf '%s\n' "${EXISTING_REQUIRED_CONTEXTS:-}" | grep -Fxq 'ci'; then
  echo "WARNING: could not read the $VARIABLE_NAME variable of $REPOSITORY, and it already requires the ci status check, so it is not reconfigured; continuing with the remaining repositories" >&2
  exit 4
fi

echo "WARNING: could not read the $VARIABLE_NAME variable of $REPOSITORY; keeping the required status checks it already has (umino-job excluded)" >&2
print_existing_contexts_without_umino_job
notice_if_no_contexts_remain
exit $?
