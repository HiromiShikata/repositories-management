#!/usr/bin/env bash
set -euo pipefail

event_name="${GATE_EVENT_NAME:?GATE_EVENT_NAME is required}"
repository="${GATE_REPOSITORY:?GATE_REPOSITORY is required}"
output_file="${GITHUB_OUTPUT:?GITHUB_OUTPUT is required}"
workflow_file="${GATE_WORKFLOW_FILE:-.github/workflows/repositories-management.yml}"
utc_weekday="${GATE_UTC_WEEKDAY:-$(date -u +%u)}"

fixed_watched_patterns=(
  ".github/workflows/*"
  ".github/dependabot.yml"
  "labels.yaml"
  "renovate.json"
)

decide() {
  echo "distribute=$1" >>"$output_file"
}

case "$event_name" in
workflow_dispatch)
  echo "Distributing: the run was started manually."
  decide true
  exit 0
  ;;
schedule) ;;
*)
  echo "Unsupported event: $event_name" >&2
  exit 1
  ;;
esac

if [ "$utc_weekday" = "1" ]; then
  echo "Distributing: the Monday scheduled run always distributes."
  decide true
  exit 0
fi

synced_patterns=()
while IFS= read -r entry; do
  synced_patterns+=("$entry")
done < <(sed -n '/FILES_TO_SYNC=(/,/^ *)/p' "$workflow_file" | grep -o '"[^"]*"' | tr -d '"')
if [ "${#synced_patterns[@]}" -eq 0 ]; then
  echo "No FILES_TO_SYNC entries found in $workflow_file" >&2
  exit 1
fi

since_run="$(gh api "repos/$repository/actions/workflows/$(basename "$workflow_file")/runs?event=schedule&per_page=100" --jq '[.workflow_runs[] | select(.conclusion == "success")][0] | select(. != null) | "\(.head_sha) \(.created_at)"')"
since_sha="${since_run%% *}"
since_time=""
if [ -n "$since_run" ]; then
  since_time="${since_run#* }"
fi
if [ -z "$since_time" ]; then
  since_time="$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ)"
fi

repository_owner="${repository%%/*}"
repository_list_token="${GATE_REPOSITORY_LIST_TOKEN:?GATE_REPOSITORY_LIST_TOKEN is required}"
new_repository="$(GH_TOKEN="$repository_list_token" gh repo list "$repository_owner" --limit 1000 --json name,isArchived,createdAt | jq -r --arg since "$since_time" '[.[] | select(.isArchived == false and .createdAt > $since) | .name] | first // empty')"
if [ -n "$new_repository" ]; then
  echo "Distributing: repository $new_repository was created after $since_time."
  decide true
  exit 0
fi

if [ -z "$since_sha" ]; then
  since_sha="$(git rev-list -1 --before="24 hours ago" HEAD)"
  if [ -z "$since_sha" ]; then
    echo "Distributing: no earlier successful scheduled run and no commit older than 24 hours."
    decide true
    exit 0
  fi
fi

if ! git cat-file -e "${since_sha}^{commit}" 2>/dev/null; then
  echo "Distributing: reference commit $since_sha is not in the local history."
  decide true
  exit 0
fi

watched_patterns=("${fixed_watched_patterns[@]}" "${synced_patterns[@]}")
changed_file="$(git diff --name-only "$since_sha" HEAD -- "${watched_patterns[@]}" | head -n 1)"
if [ -n "$changed_file" ]; then
  echo "Distributing: $changed_file changed since $since_sha."
  decide true
else
  echo "Not distributing: no watched file changed since $since_sha."
  decide false
fi
