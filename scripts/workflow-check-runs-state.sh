#!/usr/bin/env bash
set -euo pipefail

repository=${1:?repository is required}
sha=${2:?sha is required}
responses=$(gh api "repos/$repository/commits/$sha/check-runs?per_page=100" --paginate)
if printf '%s\n' "$responses" | jq -e -s 'any(.[]; has("total_count") | not)' > /dev/null; then
  responses="$responses
$(gh api "repos/$repository/commits/$sha/check-runs?per_page=100" --paginate)"
fi
printf '%s\n' "$responses" |
jq -r -s '[.[].check_runs[] | {name: .name, status: .status, conclusion: .conclusion, at: (.completed_at // .started_at)}] | group_by(.name) | map(sort_by(.at) | last) | if length == 0 then "nochecks" elif any(.status != "completed") then "pending" elif any(.conclusion != "success" and .conclusion != "skipped" and .conclusion != "neutral") then "failing" else "passing" end'
