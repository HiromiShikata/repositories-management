#!/usr/bin/env bash
# Exit 3 means the required check's app could not be established; other failures use exit 1.
set -uo pipefail

usage() {
  echo "usage: $(basename "$0") <owner>/<repo> <default-branch> [context ...]" >&2
  exit 2
}

[ "$#" -ge 2 ] || usage
REPOSITORY="$1"
DEFAULT_BRANCH="$2"
shift 2
[[ "$REPOSITORY" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || usage
[ -n "$DEFAULT_BRANCH" ] || usage

if [ "$#" -eq 0 ]; then
  CONTEXT_LINES="$("$(dirname "$0")/branch-protection-required-contexts.sh" "$REPOSITORY")" || exit 1
  [ -n "$CONTEXT_LINES" ] || { echo "ERROR: no required status check contexts resolved for $REPOSITORY" >&2; exit 1; }
  mapfile -t CONTEXTS <<< "$CONTEXT_LINES"
else
  CONTEXTS=("$@")
fi

BRANCH_SHA="$(gh api "repos/$REPOSITORY/branches/$DEFAULT_BRANCH" --jq '.commit.sha')" || {
  echo "ERROR: could not read the default branch head for $REPOSITORY" >&2
  exit 1
}
[ -n "$BRANCH_SHA" ] || { echo "ERROR: default branch head is empty for $REPOSITORY" >&2; exit 1; }

PULL_HEADS="$(gh api "repos/$REPOSITORY/pulls?state=all&sort=updated&direction=desc&per_page=10" --jq '.[].head.sha')" || {
  echo "ERROR: could not read pull request heads for $REPOSITORY" >&2
  exit 1
}
SHAS="$(printf '%s\n%s\n' "$BRANCH_SHA" "$PULL_HEADS" | awk 'NF && !seen[$0]++')"

RESULTS='[]'
for context in "${CONTEXTS[@]}"; do
  [ -n "$context" ] || { echo "ERROR: empty required status check context for $REPOSITORY" >&2; exit 1; }
  CHECK_RUN_FOUND=false
  APP_IDS=''
  while IFS= read -r sha; do
    [ -n "$sha" ] || continue
    CHECK_RUNS="$(gh api "repos/$REPOSITORY/commits/$sha/check-runs?per_page=100" --jq '.check_runs[] | [.name, (.app.id // "")] | @tsv')" || {
      echo "ERROR: could not read check runs for $REPOSITORY at $sha" >&2
      exit 1
    }
    while IFS=$'\t' read -r run_name app_id; do
      [ "$run_name" = "$context" ] || continue
      CHECK_RUN_FOUND=true
      [ -n "$app_id" ] || continue
      case " $APP_IDS " in
        *" $app_id "*) ;;
        *) APP_IDS="$APP_IDS $app_id" ;;
      esac
    done <<< "$CHECK_RUNS"
  done <<< "$SHAS"

  # APP_IDS is a space-separated token list; unquoted expansion counts tokens, not lines.
  # shellcheck disable=SC2086
  APP_ID_COUNT="$(printf '%s\n' $APP_IDS | awk 'NF { count++ } END { print count + 0 }')"
  if [ "$APP_ID_COUNT" -eq 1 ]; then
    # shellcheck disable=SC2086
    APP_ID="$(printf '%s\n' $APP_IDS | awk 'NF { print; exit }')"
    RESULTS="$(jq -c --arg context "$context" --argjson app_id "$APP_ID" '. + [{context: $context, app_id: $app_id}]' <<< "$RESULTS")" || exit 1
    continue
  fi
  if [ "$APP_ID_COUNT" -gt 1 ] || [ "$CHECK_RUN_FOUND" = true ]; then
    echo "ERROR: app id for required status check $context is unresolved or ambiguous for $REPOSITORY" >&2
    exit 3
  fi

  PROTECTION_OUTPUT="$(gh api "repos/$REPOSITORY/branches/$DEFAULT_BRANCH/protection" --jq '.required_status_checks.checks[]? | [.context, (.app_id // "")] | @tsv' 2>&1)"
  PROTECTION_STATUS=$?
  if [ "$PROTECTION_STATUS" -ne 0 ]; then
    if grep -q 'HTTP 404' <<< "$PROTECTION_OUTPUT"; then
      echo "ERROR: app id for required status check $context is unresolved for $REPOSITORY" >&2
      exit 3
    fi
    echo "ERROR: could not read branch protection for $REPOSITORY" >&2
    echo "$PROTECTION_OUTPUT" >&2
    exit 1
  fi
  PROTECTION_IDS=''
  while IFS=$'\t' read -r protected_context app_id; do
    [ "$protected_context" = "$context" ] || continue
    [ -n "$app_id" ] || continue
    case " $PROTECTION_IDS " in
      *" $app_id "*) ;;
      *) PROTECTION_IDS="$PROTECTION_IDS $app_id" ;;
    esac
  done <<< "$PROTECTION_OUTPUT"
  # PROTECTION_IDS is a space-separated token list; unquoted expansion counts tokens, not lines.
  # shellcheck disable=SC2086
  PROTECTION_ID_COUNT="$(printf '%s\n' $PROTECTION_IDS | awk 'NF { count++ } END { print count + 0 }')"
  [ "$PROTECTION_ID_COUNT" -eq 1 ] || {
    echo "ERROR: app id for required status check $context is unresolved or ambiguous for $REPOSITORY" >&2
    exit 3
  }
  # shellcheck disable=SC2086
  APP_ID="$(printf '%s\n' $PROTECTION_IDS | awk 'NF { print; exit }')"
  RESULTS="$(jq -c --arg context "$context" --argjson app_id "$APP_ID" '. + [{context: $context, app_id: $app_id}]' <<< "$RESULTS")" || exit 1
done

printf '%s\n' "$RESULTS"
