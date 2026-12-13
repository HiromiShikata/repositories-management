#!/usr/bin/env bash
set -euo pipefail

run_json=$(gh run list --workflow umino-project.yml --commit "$HEAD_SHA" --event pull_request --limit 1 --json databaseId,status)
run_id=$(jq -r '.[0].databaseId // empty' <<< "$run_json")
if [[ -z "$run_id" ]]; then
  echo "No umino-project.yml run found for $HEAD_SHA; title recheck is not required"
  exit 0
fi

status=$(jq -r '.[0].status' <<< "$run_json")
for attempt in {1..36}; do
  [[ "$status" == completed ]] && break
  if (( attempt == 36 )); then
    echo "umino-project.yml run $run_id did not complete in time" >&2
    exit 1
  fi
  sleep 10
  status=$(gh run view "$run_id" -R "$REPOSITORY" --json status --jq .status)
done

gh run rerun "$run_id" -R "$REPOSITORY"
