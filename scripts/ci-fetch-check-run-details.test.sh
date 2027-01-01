#!/usr/bin/env bash
set -uo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd)"
fetch_script="$script_dir/ci-fetch-check-run-details.sh"
upsert_script="$script_dir/ci-failure-default-branch-upsert-issue.sh"
fixture_root="$script_dir/test-fixtures/ci-fetch-check-run-details"
test_root="$(mktemp -d)"
fake_bin="$test_root/bin"
mkdir -p "$fake_bin"

cleanup() {
  rm -rf "$test_root"
}
trap cleanup EXIT

# The fake gh serves the real API responses captured under test-fixtures.
# Endpoints other than the ones the scripts call are rejected.
cat >"$fake_bin/gh" <<'FAKE_GH'
#!/usr/bin/env bash
set -euo pipefail

if [ "${1:-}" = "issue" ]; then
  case "${2:-}" in
  list)
    printf '[]\n'
    ;;
  create)
    shift 2
    while [ "$#" -gt 0 ]; do
      if [ "$1" = "--body" ]; then
        printf '%s' "$2" >"$GH_BODY_FILE"
      fi
      shift
    done
    ;;
  *)
    printf 'Unexpected gh issue command: %s\n' "$*" >&2
    exit 1
    ;;
  esac
  exit 0
fi

if [ "${1:-}" != "api" ]; then
  printf 'Unexpected gh command: %s\n' "$*" >&2
  exit 1
fi
shift
jq_filter='.'
endpoint=''
while [ "$#" -gt 0 ]; do
  case "$1" in
  --paginate)
    shift
    ;;
  --jq)
    jq_filter="$2"
    shift 2
    ;;
  --*)
    shift
    ;;
  *)
    endpoint="$1"
    shift
    ;;
  esac
done

if [[ "$endpoint" == */actions/runs/*/jobs\?per_page=100 ]]; then
  fixture="$GH_FIXTURE_DIR/jobs.json"
elif [[ "$endpoint" == */check-runs/*/annotations\?per_page=100 ]]; then
  job_id="${endpoint#*/check-runs/}"
  job_id="${job_id%%/*}"
  fixture="$GH_FIXTURE_DIR/annotations-$job_id.json"
else
  printf 'Unexpected gh api endpoint: %s\n' "$endpoint" >&2
  exit 1
fi
if [ ! -f "$fixture" ]; then
  printf 'No fixture for %s\n' "$endpoint" >&2
  exit 1
fi
jq "$jq_filter" "$fixture"
FAKE_GH
chmod +x "$fake_bin/gh"

passed=0
failed=0

# run_fetch <case name> <conclusion> <fixture case> <expected notify> <expected timed-out JSON>
run_fetch() {
  local name="$1" conclusion="$2" fixture_case="$3" expected_notify="$4" expected_names="$5"
  local case_dir="$test_root/$name"
  local output_file="$case_dir/github-output"
  mkdir -p "$case_dir"
  : >"$output_file"

  PATH="$fake_bin:$PATH" \
    GH_TOKEN="test-token" \
    GH_FIXTURE_DIR="$fixture_root/$fixture_case" \
    GITHUB_OUTPUT="$output_file" \
    SERVER_URL="https://github.com" \
    REPOSITORY="example-owner/example-repo" \
    HEAD_SHA="0123456789abcdef0123456789abcdef01234567" \
    WORKFLOW_NAME="Example CI" \
    CONCLUSION="$conclusion" \
    RUN_ID="53009803818" \
    "$fetch_script" >"$case_dir/stdout" 2>"$case_dir/stderr"
  local exit_code=$?

  if [ "$expected_notify" = "ERROR" ]; then
    if [ "$exit_code" -ne 0 ] && [ ! -s "$output_file" ]; then
      printf 'PASS %s: exited %d and wrote no output\n' "$name" "$exit_code"
      return 0
    fi
    printf 'FAIL %s: expected a non-zero exit with no output, got exit %d\n' "$name" "$exit_code"
    cat "$case_dir/stderr"
    return 1
  fi

  if [ "$exit_code" -ne 0 ]; then
    printf 'FAIL %s: exit %d\n' "$name" "$exit_code"
    cat "$case_dir/stderr"
    return 1
  fi

  local actual_notify actual_names
  actual_notify="$(grep '^notify=' "$output_file" | cut -d= -f2-)"
  actual_names="$(grep '^timed_out_job_names_json=' "$output_file" | cut -d= -f2-)"
  if [ "$actual_notify" = "$expected_notify" ] && [ "$actual_names" = "$expected_names" ]; then
    printf 'PASS %s: notify=%s names=%s\n' "$name" "$actual_notify" "$actual_names"
    return 0
  fi
  printf 'FAIL %s: expected notify=%s names=%s, got notify=%s names=%s\n' \
    "$name" "$expected_notify" "$expected_names" "$actual_notify" "$actual_names"
  return 1
}

# run_upsert <case name> <timed-out JSON> <expected body fragment>
run_upsert() {
  local name="$1" names_json="$2" expected_fragment="$3"
  local case_dir="$test_root/$name"
  local body_file="$case_dir/body"
  mkdir -p "$case_dir"

  PATH="$fake_bin:$PATH" \
    GH_TOKEN="test-token" \
    GH_BODY_FILE="$body_file" \
    REPOSITORY="example-owner/example-repo" \
    ISSUE_TITLE="[CI] Default branch: Example CI CI failure" \
    CHECK_RESULTS_URL="https://github.com/example-owner/example-repo/commit/0123/checks" \
    TIMED_OUT_JOB_NAMES_JSON="$names_json" \
    "$upsert_script" >"$case_dir/stdout" 2>"$case_dir/stderr"
  local exit_code=$?
  local body=""
  if [ -f "$body_file" ]; then
    body="$(cat "$body_file")"
  fi

  if [ "$exit_code" -eq 0 ] && [[ "$body" == *"$expected_fragment"* ]]; then
    printf 'PASS %s: body contains the expected text\n' "$name"
    return 0
  fi
  printf 'FAIL %s: exit %d, body was:\n%s\n' "$name" "$exit_code" "$body"
  cat "$case_dir/stderr"
  return 1
}

run_case() {
  if "$@"; then
    passed=$((passed + 1))
  else
    failed=$((failed + 1))
  fi
}

run_case run_fetch failure-notifies failure empty true '[]'
run_case run_fetch timeout-cancelled-notifies-with-job-name cancelled timeout-cancelled true '["Analyze (javascript-typescript)"]'
run_case run_fetch superseded-cancel-is-not-notified cancelled superseded-cancelled false '[]'
run_case run_fetch timeout-and-superseded-notifies-only-timed-out-job cancelled timeout-and-superseded true '["Analyze (javascript-typescript)"]'
run_case run_fetch annotation-lookup-failure-exits-non-zero cancelled annotation-lookup-fails ERROR ''
run_case run_upsert upsert-timeout-body-names-the-job '["Analyze (javascript-typescript)"]' "- \`Analyze (javascript-typescript)\`"
run_case run_upsert upsert-timeout-body-has-check-link '["Analyze (javascript-typescript)"]' 'https://github.com/example-owner/example-repo/commit/0123/checks'
run_case run_upsert upsert-failure-body-unchanged '[]' 'CI failed on the default branch.'

printf 'Passed: %d, Failed: %d\n' "$passed" "$failed"
[ "$failed" -eq 0 ]
