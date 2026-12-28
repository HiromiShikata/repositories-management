#!/usr/bin/env bash
# Approves and merges the common file sync pull requests of every non-archived
# repository of an organization, within the 7-minute limit of the
# repositories-management job.
#
# Reads run in parallel, one repository per worker. Writes (approvals and merges)
# pass through a gate that keeps consecutive write starts at least
# WRITE_INTERVAL_SECONDS apart. GitHub's secondary rate limits allow no more than
# 80 content-generating requests per minute and recommend waiting at least one
# second between writes. The default of 1.5 seconds leaves room for the process
# start jitter after the gate (up to about 0.3 seconds measured), so consecutive
# requests stay above one second apart and at most 40 start per minute.
#
# Usage: dependency-pull-request-approval.sh <organization>
# Environment:
#   GH_APP_TOKEN    reads repositories, pull requests and check runs
#   GH_OWNER_TOKEN  approves and merges pull requests
#   DPRA_READ_WORKERS, DPRA_WRITE_WORKERS, DPRA_WRITE_INTERVAL_SECONDS  tuning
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

# Writes the URL of every eligible pull request of one repository to CANDIDATE_DIR.
list_candidates() {
  local repository="$1"
  local pulls url sha state
  pulls=$(GH_TOKEN="$GH_APP_TOKEN" gh api "repos/$ORG_NAME/$repository/pulls?state=open&per_page=100" --jq ".[] | select(.user.login == \"$BOT_LOGIN\") | select(.head.repo.full_name == \"$ORG_NAME/$repository\") | select(.head.ref | startswith(\"$BRANCH_PREFIX\")) | [.html_url, .head.sha] | @tsv") || {
    echo "Warning: Failed to list open pull requests for $ORG_NAME/$repository"
    return 0
  }
  while IFS=$'\t' read -r url sha; do
    [ -n "$url" ] || continue
    state=$(GH_TOKEN="$GH_APP_TOKEN" "$CHECK_STATE_SCRIPT" "$ORG_NAME/$repository" "$sha") || {
      echo "Warning: Failed to read check runs for $url"
      continue
    }
    if [ "$state" = "nochecks" ] || [ "$state" = "failing" ]; then
      echo "Skipping $url because its check state is $state"
      continue
    fi
    echo "$url" >>"$CANDIDATE_DIR/$repository"
  done <<<"$pulls"
  return 0
}

# Blocks until the next write may start. The gate lock is held while sleeping,
# so the starts of concurrent writers are serialized at least the interval apart.
write_gate() {
  (
    flock 9
    delay=$(awk -v now="$EPOCHREALTIME" -v last="$(cat "$GATE_TIME_FILE")" -v gap="$WRITE_INTERVAL_SECONDS" 'BEGIN { wait = gap - (now - last); printf "%.3f", (wait > 0 ? wait : 0) }')
    sleep "$delay"
    echo "$EPOCHREALTIME" >"$GATE_TIME_FILE"
  ) 9>"$GATE_LOCK_FILE"
}

# Approves one pull request, then merges it with auto merge; a direct merge is
# the fallback when enabling auto merge fails. Failures are reported and do not stop
# the remaining pull requests.
approve_and_merge() {
  local url="$1"
  write_gate
  GH_TOKEN="$GH_OWNER_TOKEN" gh pr review --approve "$url" || echo "Warning: Failed to approve $url"
  write_gate
  GH_TOKEN="$GH_OWNER_TOKEN" gh pr merge --auto --squash "$url" && return 0
  write_gate
  GH_TOKEN="$GH_OWNER_TOKEN" gh pr merge --squash "$url" || echo "Warning: Failed to merge $url"
  return 0
}

# Worker modes: the main run calls this script again once per repository or per
# pull request, so every worker shares the environment exported by the main run.
case "${1:-}" in
  --list-candidates)
    list_candidates "$2"
    exit 0
    ;;
  --approve-and-merge)
    approve_and_merge "$2"
    exit 0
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
xargs -r -P "$WRITE_WORKERS" -I{} "$SCRIPT_PATH" --approve-and-merge {} <"$CANDIDATE_LIST"
write_status=$?

if [ "$read_status" -ne 0 ] || [ "$write_status" -ne 0 ]; then
  echo "Dependency pull request approval finished with failures (read status $read_status, write status $write_status)" >&2
  exit 1
fi
