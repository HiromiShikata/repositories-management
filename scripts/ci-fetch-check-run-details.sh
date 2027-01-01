#!/usr/bin/env bash
set -euo pipefail

if [ -z "${SERVER_URL:-}" ]; then
  echo "SERVER_URL environment variable is required" >&2
  exit 1
fi
if [ -z "${REPOSITORY:-}" ]; then
  echo "REPOSITORY environment variable is required" >&2
  exit 1
fi
if [ -z "${HEAD_SHA:-}" ]; then
  echo "HEAD_SHA environment variable is required" >&2
  exit 1
fi
if [ -z "${WORKFLOW_NAME:-}" ]; then
  echo "WORKFLOW_NAME environment variable is required" >&2
  exit 1
fi
if [ -z "${CONCLUSION:-}" ]; then
  echo "CONCLUSION environment variable is required" >&2
  exit 1
fi
if [ -z "${RUN_ID:-}" ]; then
  echo "RUN_ID environment variable is required" >&2
  exit 1
fi
if [ -z "${GITHUB_OUTPUT:-}" ]; then
  echo "GITHUB_OUTPUT environment variable is required" >&2
  exit 1
fi

TIMEOUT_MESSAGE_PREFIX='The job has exceeded the maximum execution time'
ISSUE_TITLE="[CI] Default branch: ${WORKFLOW_NAME} CI failure"
CHECK_RESULTS_URL="${SERVER_URL}/${REPOSITORY}/commit/${HEAD_SHA}/checks"

case "$CONCLUSION" in
failure)
  NOTIFY=true
  TIMED_OUT_JOB_NAMES_JSON='[]'
  ;;
cancelled)
  # A cancelled run is notified only when one of its jobs hit the job timeout.
  # Cancellation by a newer run carries a different annotation and is not notified.
  JOBS_JSON=$(gh api --paginate "repos/${REPOSITORY}/actions/runs/${RUN_ID}/jobs?per_page=100" --jq '.jobs[]' | jq -s -c '.')
  CANCELLED_JOB_ROWS=$(jq -r '.[] | select(.conclusion == "cancelled") | [.id, .name] | @tsv' <<<"$JOBS_JSON")
  TIMED_OUT_JOB_NAMES=()
  while IFS=$'\t' read -r job_id job_name; do
    if [ -z "$job_id" ]; then
      continue
    fi
    ANNOTATIONS_JSON=$(gh api --paginate "repos/${REPOSITORY}/check-runs/${job_id}/annotations?per_page=100" --jq '.[]' | jq -s -c '.')
    HAS_TIMEOUT_ANNOTATION=$(jq --arg prefix "$TIMEOUT_MESSAGE_PREFIX" 'any(.[]; (.message // "") | startswith($prefix))' <<<"$ANNOTATIONS_JSON")
    if [ "$HAS_TIMEOUT_ANNOTATION" = "true" ]; then
      TIMED_OUT_JOB_NAMES+=("$job_name")
    fi
  done <<<"$CANCELLED_JOB_ROWS"
  if [ "${#TIMED_OUT_JOB_NAMES[@]}" -eq 0 ]; then
    TIMED_OUT_JOB_NAMES_JSON='[]'
  else
    TIMED_OUT_JOB_NAMES_JSON=$(jq -n -c '$ARGS.positional' --args -- "${TIMED_OUT_JOB_NAMES[@]}")
  fi
  if [ "$TIMED_OUT_JOB_NAMES_JSON" = "[]" ]; then
    NOTIFY=false
  else
    NOTIFY=true
  fi
  ;;
*)
  echo "Unsupported workflow run conclusion: ${CONCLUSION}" >&2
  exit 1
  ;;
esac

{
  echo "issue_title=${ISSUE_TITLE}"
  echo "check_results_url=${CHECK_RESULTS_URL}"
  echo "notify=${NOTIFY}"
  echo "timed_out_job_names_json=${TIMED_OUT_JOB_NAMES_JSON}"
} >> "$GITHUB_OUTPUT"
