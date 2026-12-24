#!/usr/bin/env bash
set -uo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
bin="$tmp/bin"
mkdir -p "$bin"
cat >"$bin/gh" <<'FAKE'
#!/usr/bin/env bash
set -euo pipefail
[ "${1:-}" = api ] || { echo "Unexpected gh command: $*" >&2; exit 1; }
shift; endpoint=''; filter='.'
while [ "$#" -gt 0 ]; do
  case "$1" in --jq) filter="$2"; shift 2;; --*) shift;; *) endpoint="$1"; shift;; esac
done
f="$GH_FIXTURE_DIR/$GH_SCENARIO"
case "$endpoint" in
  */actions/variables/PULL_REQUEST_CHECKS_IN_REPOSITORY_CI) [ -f "$f-variable.json" ] && jq -r "$filter" "$f-variable.json" || { [ "$GH_SCENARIO" = failing ] && echo 'HTTP 500' >&2 || echo 'HTTP 404' >&2; exit 1; };;
  */branches/*/protection) [ -f "$f-protection.json" ] && jq -r "$filter" "$f-protection.json" || { echo 'HTTP 404' >&2; exit 1; };;
  */branches/*) jq -r "$filter" "$f-branch.json";;
  */pulls\?state=all\&sort=updated\&direction=desc\&per_page=10) jq -r "$filter" "$f-pulls.json";;
  */commits/*/check-runs\?per_page=100) sha="${endpoint#*/commits/}"; sha="${sha%%/*}"; jq -r "$filter" "$f-check-$sha.json";;
  *) echo "Unexpected gh api endpoint: $endpoint" >&2; exit 1;;
esac
FAKE
chmod +x "$bin/gh"
fixture="$tmp/fixtures"; mkdir -p "$fixture"
cat >"$fixture/base-branch.json" <<'EOF'
{"commit":{"sha":"mainsha"}}
EOF
cat >"$fixture/base-pulls.json" <<'EOF'
[{"head":{"sha":"prsha"}}]
EOF
cat >"$fixture/base-check-mainsha.json" <<'EOF'
{"check_runs":[{"name":"umino-job","app":{"id":15368}}]}
EOF
cat >"$fixture/base-check-prsha.json" <<'EOF'
{"check_runs":[]}
EOF
cat >"$fixture/true-variable.json" <<'EOF'
{"value":"true"}
EOF
cat >"$fixture/true-branch.json" <<'EOF'
{"commit":{"sha":"mainsha"}}
EOF
cat >"$fixture/true-pulls.json" <<'EOF'
[{"head":{"sha":"prsha"}}]
EOF
cat >"$fixture/true-check-mainsha.json" <<'EOF'
{"check_runs":[]}
EOF
cat >"$fixture/true-check-prsha.json" <<'EOF'
{"check_runs":[{"name":"ci","app":{"id":15368}},{"name":"umino-job","app":{"id":15368}}]}
EOF
cat >"$fixture/ambiguous-check-mainsha.json" <<'EOF'
{"check_runs":[{"name":"umino-job","app":{"id":15368}},{"name":"umino-job","app":{"id":99999}}]}
EOF
cat >"$fixture/ambiguous-branch.json" <<'EOF'
{"commit":{"sha":"mainsha"}}
EOF
cat >"$fixture/ambiguous-pulls.json" <<'EOF'
[]
EOF
cat >"$fixture/protection-protection.json" <<'EOF'
{"required_status_checks":{"checks":[{"context":"umino-job","app_id":15368}]}}
EOF
cat >"$fixture/protection-check-mainsha.json" <<'EOF'
{"check_runs":[]}
EOF
cat >"$fixture/protection-branch.json" <<'EOF'
{"commit":{"sha":"mainsha"}}
EOF
cat >"$fixture/protection-pulls.json" <<'EOF'
[]
EOF
cat >"$fixture/missing-branch.json" <<'EOF'
{"commit":{"sha":"mainsha"}}
EOF
cat >"$fixture/missing-pulls.json" <<'EOF'
[]
EOF
cat >"$fixture/missing-check-mainsha.json" <<'EOF'
{"check_runs":[]}
EOF

failures=0
run_case() {
  name="$1"; expected_status="$2"; expected="$3"; shift 3
  out="$tmp/out"; err="$tmp/err"
  GH_FIXTURE_DIR="$fixture" GH_SCENARIO="$name" PATH="$bin:$PATH" "$root/scripts/branch-protection-required-checks.sh" "$@" >"$out" 2>"$err"; status=$?
  if [ "$status" -ne "$expected_status" ]; then echo "FAIL $name: status $status"; failures=$((failures+1)); fi
  if [ -n "$expected" ] && [ "$(cat "$out")" != "$expected" ]; then echo "FAIL $name: stdout $(cat "$out")"; failures=$((failures+1)); fi
  if [ -z "$expected" ] && [ -s "$out" ]; then echo "FAIL $name: stdout not empty"; failures=$((failures+1)); fi
}
run_case base 0 '[{"context":"umino-job","app_id":15368}]' owner/repo main
run_case true 0 '[{"context":"ci","app_id":15368},{"context":"umino-job","app_id":15368}]' owner/repo main
run_case ambiguous 3 '' owner/repo main umino-job
run_case protection 0 '[{"context":"umino-job","app_id":15368}]' owner/repo main umino-job
run_case missing 3 '' owner/repo main umino-job
run_case base 0 '[{"context":"umino-job","app_id":15368}]' owner/repo main umino-job
run_case base 2 '' ownerrepo main
run_case failing 1 '' owner/repo main
grep -q WARNING "$tmp/err" 2>/dev/null || true
echo "Passed: $((8-failures)), Failed: $failures"
[ "$failures" -eq 0 ]
