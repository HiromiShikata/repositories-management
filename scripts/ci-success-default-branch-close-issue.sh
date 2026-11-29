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
if [ -z "${RUN_URL:-}" ]; then
  echo "RUN_URL environment variable is required" >&2
  exit 1
fi

BODY="CI succeeded on the default branch. [View the successful run](${RUN_URL})"

EXISTING_ISSUE_NUMBER=$(gh issue list \
  --repo "$REPOSITORY" \
  --state open \
  --search "$ISSUE_TITLE in:title" \
  --json number,title,author \
  | jq -r --arg title "$ISSUE_TITLE" '.[] | select(.title == $title and .author.login == "github-actions[bot]") | .number' \
  | head -n1)

if [ -n "$EXISTING_ISSUE_NUMBER" ]; then
  gh issue comment "$EXISTING_ISSUE_NUMBER" \
    --repo "$REPOSITORY" \
    --body "$BODY"
  gh issue close "$EXISTING_ISSUE_NUMBER" \
    --repo "$REPOSITORY" \
    --reason completed
fi
