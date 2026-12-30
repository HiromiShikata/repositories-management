#!/usr/bin/env bash
# Usage: branch-protection-required-checks-json.sh <owner>/<repo> <default-branch>; exits 0 on success, 1 on other failures, or 3 when protection must be skipped.
set -uo pipefail

[ "$#" -eq 2 ] || {
  echo "usage: $(basename "$0") <owner>/<repo> <default-branch>" >&2
  exit 2
}

REPOSITORY="$1"
DEFAULT_BRANCH="$2"

if [ -z "${REQUIRED_CONTEXT_LINES-}" ]; then
  printf '%s\n' '[]'
  exit 0
fi

TEMP_DIRECTORY="$(mktemp -d)"
trap 'rm -rf "$TEMP_DIRECTORY"' EXIT

mapfile -t REQUIRED_CONTEXT_ARGS <<< "$REQUIRED_CONTEXT_LINES"
CONTEXT_ARGS=()
for context in "${REQUIRED_CONTEXT_ARGS[@]}"; do
  [ -n "$context" ] && CONTEXT_ARGS+=("$context")
done

"$(dirname "$0")/branch-protection-required-checks.sh" \
  "$REPOSITORY" "$DEFAULT_BRANCH" "${CONTEXT_ARGS[@]}" \
  >"$TEMP_DIRECTORY/stdout" 2>"$TEMP_DIRECTORY/stderr"
REQUEST_EXIT_CODE=$?

if [ "$REQUEST_EXIT_CODE" -eq 0 ]; then
  cat "$TEMP_DIRECTORY/stdout"
  exit 0
fi

if [ "$REQUEST_EXIT_CODE" -eq 3 ]; then
  echo "WARNING: not protecting $REPOSITORY because the app of a required status check it must report could not be established from its check runs or its existing protection, so requiring it would make its pull requests permanently unmergeable" >&2
  exit 3
fi

echo "WARNING: could not resolve the app of a required status check for $REPOSITORY; continuing with the remaining repositories" >&2
exit 1
