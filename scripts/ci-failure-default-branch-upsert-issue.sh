#!/usr/bin/env bash
set -euo pipefail

if [ -z "${REPOSITORY:-}" ]; then
  echo "REPOSITORY environment variable is required" >&2
  exit 1
fi
if [ -z "${ISSUE_TITLE:-}" ]; then
  echo "ISSUE_TITLE environment variable is required" >&2
  exit 1
fi
if [ -z "${CHECK_RESULTS_URL:-}" ]; then
  echo "CHECK_RESULTS_URL environment variable is required" >&2
  exit 1
fi

TIMED_OUT_JOB_NAMES_JSON="${TIMED_OUT_JOB_NAMES_JSON:-[]}"

if [ "$TIMED_OUT_JOB_NAMES_JSON" = "[]" ]; then
  BODY="CI failed on the default branch. [View failed checks](${CHECK_RESULTS_URL})"
else
  TIMED_OUT_JOB_LIST=$(jq -r '.[] | "- `" + . + "`"' <<<"$TIMED_OUT_JOB_NAMES_JSON")
  BODY=$(printf 'CI timed out on the default branch. These jobs exceeded the maximum execution time and were cancelled:\n\n%s\n\n[View failed checks](%s)' "$TIMED_OUT_JOB_LIST" "$CHECK_RESULTS_URL")
fi

EXISTING_ISSUE_NUMBER=$(gh issue list \
  --repo "$REPOSITORY" \
  --state open \
  --limit 1000 \
  --search "$ISSUE_TITLE in:title" \
  --json number,title \
  | jq -r --arg title "$ISSUE_TITLE" '.[] | select(.title == $title) | .number' \
  | head -n1)

if [ -n "$EXISTING_ISSUE_NUMBER" ]; then
  gh issue comment "$EXISTING_ISSUE_NUMBER" \
    --repo "$REPOSITORY" \
    --body "$BODY"
else
  gh issue create \
    --repo "$REPOSITORY" \
    --title "$ISSUE_TITLE" \
    --body "$BODY"
fi
