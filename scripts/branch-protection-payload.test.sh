#!/usr/bin/env bash
set -uo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"; failures=0
run() { name="$1"; mode="$2"; input="$3"; status="$4"; expected="$5"; out="$(mktemp)"; err="$(mktemp)"; "$root/scripts/branch-protection-payload.sh" "$mode" "$input" >"$out" 2>"$err"; actual=$?; [ "$actual" -eq "$status" ] || { echo "FAIL $name: status $actual"; failures=$((failures+1)); }; if [ "$status" -eq 0 ]; then jq -e --argjson e "$expected" '. == $e' "$out" >/dev/null || { echo "FAIL $name: payload"; failures=$((failures+1)); }; fi; }
checks='[{"context":"umino-job","app_id":15368}]'
full='{"required_status_checks":{"strict":false,"checks": [{"context":"umino-job","app_id":15368}]},"enforce_admins":false,"required_pull_request_reviews":{"required_approving_review_count":0,"require_code_owner_reviews":false},"restrictions":null,"required_linear_history":false,"allow_force_pushes":false,"allow_deletions":false,"required_conversation_resolution":true}'
run full full "$checks" 0 "$full"
run checks required-status-checks "$checks" 0 '{"strict":false,"checks":[{"context":"umino-job","app_id":15368}]}'
run invalid full nope 2 '{}'; run empty required-status-checks '[]' 2 '{}'; run empty-full full '[]' 0 '{"required_status_checks":null,"enforce_admins":false,"required_pull_request_reviews":{"required_approving_review_count":0,"require_code_owner_reviews":false},"restrictions":null,"required_linear_history":false,"allow_force_pushes":false,"allow_deletions":false,"required_conversation_resolution":true}'; run noninteger full '[{"context":"x","app_id":"1"}]' 2 '{}'; run unknown nope "$checks" 2 '{}'
echo "Failed: $failures"; [ "$failures" -eq 0 ]
