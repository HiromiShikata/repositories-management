#!/usr/bin/env bash
set -uo pipefail
export LC_ALL=C

SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
SCRIPT_DIR="$(dirname "$SCRIPT_PATH")"
export BRANCH_PREFIX="project-common/update-common-files-"
export BOT_LOGIN="hs-bot-gh-app[bot]"
export GH_APP_TOKEN="${GH_APP_TOKEN:-}"
export GH_OWNER_TOKEN="${GH_OWNER_TOKEN:-}"
export CHECK_STATE_SCRIPT="${DPRA_CHECK_STATE_SCRIPT:-$SCRIPT_DIR/workflow-check-runs-state.sh}"
export WRITE_INTERVAL_SECONDS="${DPRA_WRITE_INTERVAL_SECONDS:-1.5}"

list_candidates() {
  local repository="$1" pulls number url
  pulls=$(GH_TOKEN="$GH_APP_TOKEN" gh api "repos/$ORG_NAME/$repository/pulls?state=open&per_page=100" --jq ".[] | select(.user.login == \"$BOT_LOGIN\") | select(.head.repo.full_name == \"$ORG_NAME/$repository\") | select(.head.ref | startswith(\"$BRANCH_PREFIX\")) | [.number, .html_url] | @tsv") || {
    echo "Warning: Failed to list open pull requests for $ORG_NAME/$repository"
    return 1
  }
  while IFS=$'\t' read -r number url; do
    [ -n "$url" ] || continue
    printf '%s %s %s\n' "$repository" "$number" "$url" >>"$CANDIDATE_DIR/$repository"
  done <<<"$pulls"
  return 0
}

write_gate() {
  (
    flock 9
    delay=$(awk -v now="$EPOCHREALTIME" -v last="$(cat "$GATE_TIME_FILE")" -v gap="$WRITE_INTERVAL_SECONDS" 'BEGIN { wait = gap - (now - last); printf "%.3f", (wait > 0 ? wait : 0) }')
    sleep "$delay"
    echo "$EPOCHREALTIME" >"$GATE_TIME_FILE"
  ) 9>"$GATE_LOCK_FILE"
}

approve_and_merge() {
  local repository="$1" number="$2" url="$3" head_sha state failed=0
  head_sha=$(GH_TOKEN="$GH_APP_TOKEN" gh api "repos/$ORG_NAME/$repository/pulls/$number" --jq '.head.sha') || {
    echo "Warning: Failed to read $url"
    return 1
  }
  state=$(GH_TOKEN="$GH_APP_TOKEN" "$CHECK_STATE_SCRIPT" "$ORG_NAME/$repository" "$head_sha") || {
    echo "Warning: Failed to read check runs for $url"
    return 1
  }
  if [ "$state" = "nochecks" ] || [ "$state" = "failing" ]; then
    echo "Skipping $url because its check state is $state"
    return 0
  fi
  write_gate
  current_head_sha=$(GH_TOKEN="$GH_APP_TOKEN" gh api "repos/$ORG_NAME/$repository/pulls/$number" --jq '.head.sha') || {
    echo "Warning: Failed to re-read $url"
    return 1
  }
  if [ "$current_head_sha" != "$head_sha" ]; then
    echo "Skipping $url because its head moved from $head_sha to $current_head_sha after the check"
    return 1
  fi
  GH_TOKEN="$GH_OWNER_TOKEN" gh pr review --approve "$url" || {
    echo "Warning: Failed to approve $url"
    failed=1
  }
  write_gate
  if ! GH_TOKEN="$GH_OWNER_TOKEN" gh pr merge --auto --squash --match-head-commit "$head_sha" "$url"; then
    write_gate
    GH_TOKEN="$GH_OWNER_TOKEN" gh pr merge --squash --match-head-commit "$head_sha" "$url" || {
      echo "Warning: Failed to merge $url"
      failed=1
    }
  fi
  return "$failed"
}

case "${1:-}" in
  --list-candidates)
    list_candidates "$2"
    exit $?
    ;;
  --approve-and-merge)
    approve_and_merge "$2" "$3" "$4"
    exit $?
    ;;
esac

ORG_NAME="${1:?usage: dependency-pull-request-approval.sh <organization>}"
READ_WORKERS="${DPRA_READ_WORKERS:-8}"
WRITE_WORKERS="${DPRA_WRITE_WORKERS:-6}"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT
export ORG_NAME
export CANDIDATE_DIR="$WORK_DIR/candidates"
export GATE_TIME_FILE="$WORK_DIR/write-gate-time"
export GATE_LOCK_FILE="$WORK_DIR/write-gate.lock"
mkdir -p "$CANDIDATE_DIR"
: >"$GATE_TIME_FILE"

REPOSITORY_NAMES=$(GH_TOKEN="$GH_APP_TOKEN" gh repo list "$ORG_NAME" --limit 1000 --json name,isArchived | jq -r '.[] | select(.isArchived == false) | .name') || {
  echo "Failed to list repositories in $ORG_NAME" >&2
  exit 1
}

xargs -r -P "$READ_WORKERS" -I{} "$SCRIPT_PATH" --list-candidates {} <<<"$REPOSITORY_NAMES"
read_status=$?

CANDIDATE_LIST="$WORK_DIR/approval-candidates"
find "$CANDIDATE_DIR" -type f -exec cat {} + >"$CANDIDATE_LIST"
xargs -r -P "$WRITE_WORKERS" -L 1 "$SCRIPT_PATH" --approve-and-merge <"$CANDIDATE_LIST"
write_status=$?

if [ "$read_status" -ne 0 ] || [ "$write_status" -ne 0 ]; then
  echo "Dependency pull request approval finished with failures (read status $read_status, write status $write_status)" >&2
  exit 1
fi
