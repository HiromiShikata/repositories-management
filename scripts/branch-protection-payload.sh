#!/usr/bin/env bash
set -uo pipefail

[ "$#" -eq 2 ] || exit 2
MODE="$1"
CHECKS_JSON="$2"
case "$MODE" in
  full|required-status-checks) ;;
  *) exit 2 ;;
esac

# An empty list is valid only for the full payload: a repository with no required status check gets "required_status_checks": null.
jq -e 'type == "array" and all(.[]; type == "object" and (.context | type) == "string" and (.app_id | type) == "number" and (.app_id | floor) == .app_id)' <<< "$CHECKS_JSON" >/dev/null 2>&1 || exit 2
if [ "$MODE" = required-status-checks ] && [ "$(jq 'length' <<< "$CHECKS_JSON")" -eq 0 ]; then
  exit 2
fi

if [ "$MODE" = full ]; then
  jq -cn --argjson checks "$CHECKS_JSON" '{required_status_checks:(if ($checks | length) == 0 then null else {strict:false,checks:$checks} end),enforce_admins:false,required_pull_request_reviews:{required_approving_review_count:0,require_code_owner_reviews:false},restrictions:null,required_linear_history:false,allow_force_pushes:false,allow_deletions:false,required_conversation_resolution:true}'
else
  jq -cn --argjson checks "$CHECKS_JSON" '{strict:false,checks:$checks}'
fi
