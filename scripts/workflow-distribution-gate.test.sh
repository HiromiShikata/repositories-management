#!/usr/bin/env bash
set -uo pipefail

script_path="$(cd "$(dirname "$0")" && pwd)/workflow-distribution-gate.sh"
test_root="$(mktemp -d)"
fake_bin="$test_root/bin"
fixture_root="$test_root/fixtures"
mkdir -p "$fake_bin" "$fixture_root"

cleanup() {
  rm -rf "$test_root"
}
trap cleanup EXIT

cat >"$fake_bin/gh" <<'FAKE_GH'
#!/usr/bin/env bash
set -euo pipefail

if [ "${1:-}" = "api" ]; then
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
  if [[ "$endpoint" == */actions/workflows/*/runs?event=schedule\&per_page=100 ]]; then
    jq -r "$jq_filter" "$GH_FIXTURE_DIR/runs.json"
  elif [[ "$endpoint" == */actions/runs/*/jobs?per_page=100 ]]; then
    run_id="${endpoint##*/actions/runs/}"
    run_id="${run_id%%/*}"
    jq -r "$jq_filter" "$GH_FIXTURE_DIR/jobs-$run_id.json"
  else
    printf 'Unexpected gh api endpoint: %s\n' "$endpoint" >&2
    exit 1
  fi
elif [ "${1:-}" = "repo" ] && [ "${2:-}" = "list" ]; then
  cat "$GH_FIXTURE_DIR/repositories.json"
else
  printf 'Unexpected gh command: %s\n' "$*" >&2
  exit 1
fi
FAKE_GH
chmod +x "$fake_bin/gh"

write_workflow() {
  mkdir -p "$1/.github/workflows"
  cat >"$1/.github/workflows/repositories-management.yml" <<'WORKFLOW'
FILES_TO_SYNC=(
  "scripts/example-synced.sh"
)
WORKFLOW
}

create_repository() {
  repository_path="$1"
  git -C "$repository_path" init -q
  git -C "$repository_path" config user.name Test
  git -C "$repository_path" config user.email test@example.com
  write_workflow "$repository_path"
  git -C "$repository_path" add .
  git -C "$repository_path" commit -q -m baseline
  git -C "$repository_path" rev-parse HEAD
}

write_case_fixture() {
  case_name="$1"
  baseline_sha="$2"
  sed "s/BASELINE/$baseline_sha/g" "$fixture_root/$case_name-runs.json" >"$fixture_root/runs.json"
  for jobs_fixture in "$fixture_root/$case_name"-jobs-*.json; do
    [ -e "$jobs_fixture" ] || continue
    cp "$jobs_fixture" "$fixture_root/$(basename "$jobs_fixture" | sed "s/^$case_name-//")"
  done
  cp "$fixture_root/$case_name-repositories.json" "$fixture_root/repositories.json"
}

run_case() {
  test_name="$1"
  fixture_name="$2"
  expected_decision="$3"
  expected_message="$4"
  repository_path="$test_root/$test_name"
  mkdir -p "$repository_path"
  baseline_sha="$(create_repository "$repository_path")"
  write_case_fixture "$fixture_name" "$baseline_sha"
  output_file="$repository_path/output"
  output="$(
    cd "$repository_path" || exit
    PATH="$fake_bin:$PATH" \
      GH_FIXTURE_DIR="$fixture_root" \
      GATE_EVENT_NAME=schedule \
      GATE_REPOSITORY=example-owner/example-repository \
      GATE_REPOSITORY_LIST_TOKEN=test-token \
      GATE_UTC_WEEKDAY=2 \
      GITHUB_OUTPUT="$output_file" \
      "$script_path"
  )"
  actual_decision="$(cat "$output_file" 2>/dev/null || true)"
  if [ "$actual_decision" != "distribute=$expected_decision" ]; then
    printf 'FAIL %s: expected output decision distribute=%s, got %s\n' "$test_name" "$expected_decision" "${actual_decision:-<empty>}"
    return 1
  fi
  if [[ "$output" != *"$expected_message"* ]]; then
    printf 'FAIL %s: expected stdout to contain %s, got %s\n' "$test_name" "$expected_message" "$output"
    return 1
  fi
  printf 'PASS %s\n' "$test_name"
  return 0
}

cat >"$fixture_root/ac1-run-failure-with-successful-distribution-jobs-runs.json" <<'JSON'
{"workflow_runs":[{"id":101,"run_started_at":"2026-12-19T10:00:00Z","head_sha":"BASELINE","conclusion":"failure","status":"completed","created_at":"2026-12-19T10:00:01Z"}]}
JSON
cat >"$fixture_root/ac1-run-failure-with-successful-distribution-jobs-jobs-101.json" <<'JSON'
{"jobs":[{"name":"distribution-gate","conclusion":"success"},{"name":"update-repos","conclusion":"success"},{"name":"label-sync","conclusion":"skipped"},{"name":"secrets-sync","conclusion":"success"},{"name":"repository-config","conclusion":"failure"}]}
JSON
cat >"$fixture_root/ac1-run-failure-with-successful-distribution-jobs-repositories.json" <<'JSON'
[{"name":"new-repository","isArchived":false,"createdAt":"2026-12-20T10:00:00Z"}]
JSON

cat >"$fixture_root/ac2-newer-update-failure-runs.json" <<'JSON'
{"workflow_runs":[{"id":201,"run_started_at":"2026-12-19T12:00:00Z","head_sha":"NEWER","conclusion":"success","status":"completed","created_at":"2026-12-19T12:00:01Z"},{"id":202,"run_started_at":"2026-12-18T12:00:00Z","head_sha":"BASELINE","conclusion":"failure","status":"completed","created_at":"2026-12-18T12:00:01Z"}]}
JSON
cat >"$fixture_root/ac2-newer-update-failure-jobs-201.json" <<'JSON'
{"jobs":[{"name":"distribution-gate","conclusion":"success"},{"name":"update-repos","conclusion":"failure"},{"name":"label-sync","conclusion":"success"},{"name":"secrets-sync","conclusion":"success"}]}
JSON
cat >"$fixture_root/ac2-newer-update-failure-jobs-202.json" <<'JSON'
{"jobs":[{"name":"distribution-gate","conclusion":"success"},{"name":"update-repos","conclusion":"success"},{"name":"label-sync","conclusion":"skipped"},{"name":"secrets-sync","conclusion":"success"}]}
JSON
cat >"$fixture_root/ac2-newer-update-failure-repositories.json" <<'JSON'
[{"name":"new-repository","isArchived":false,"createdAt":"2026-12-20T10:00:00Z"}]
JSON

cat >"$fixture_root/ac3-newer-label-failure-runs.json" <<'JSON'
{"workflow_runs":[{"id":301,"run_started_at":"2026-12-19T12:00:00Z","head_sha":"NEWER","conclusion":"success","status":"completed","created_at":"2026-12-19T12:00:01Z"},{"id":302,"run_started_at":"2026-12-18T12:00:00Z","head_sha":"BASELINE","conclusion":"failure","status":"completed","created_at":"2026-12-18T12:00:01Z"}]}
JSON
cat >"$fixture_root/ac3-newer-label-failure-jobs-301.json" <<'JSON'
{"jobs":[{"name":"distribution-gate","conclusion":"success"},{"name":"update-repos","conclusion":"success"},{"name":"label-sync","conclusion":"cancelled"},{"name":"secrets-sync","conclusion":"success"}]}
JSON
cat >"$fixture_root/ac3-newer-label-failure-jobs-302.json" <<'JSON'
{"jobs":[{"name":"distribution-gate","conclusion":"success"},{"name":"update-repos","conclusion":"success"},{"name":"label-sync","conclusion":"success"},{"name":"secrets-sync","conclusion":"skipped"}]}
JSON
cat >"$fixture_root/ac3-newer-label-failure-repositories.json" <<'JSON'
[{"name":"new-repository","isArchived":false,"createdAt":"2026-12-20T10:00:00Z"}]
JSON

cat >"$fixture_root/ac4-gate-failure-runs.json" <<'JSON'
{"workflow_runs":[{"id":401,"run_started_at":"2026-12-19T12:00:00Z","head_sha":"BASELINE","conclusion":"success","status":"completed","created_at":"2026-12-19T12:00:01Z"}]}
JSON
cat >"$fixture_root/ac4-gate-failure-jobs-401.json" <<'JSON'
{"jobs":[{"name":"distribution-gate","conclusion":"failure"},{"name":"update-repos","conclusion":"success"},{"name":"label-sync","conclusion":"success"},{"name":"secrets-sync","conclusion":"success"}]}
JSON
cat >"$fixture_root/ac4-gate-failure-repositories.json" <<'JSON'
[{"name":"existing-repository","isArchived":false,"createdAt":"2026-12-18T10:00:00Z"}]
JSON

cat >"$fixture_root/ac4-gate-cancelled-runs.json" <<'JSON'
{"workflow_runs":[{"id":402,"run_started_at":"2026-12-19T12:00:00Z","head_sha":"BASELINE","conclusion":"success","status":"completed","created_at":"2026-12-19T12:00:01Z"}]}
JSON
cat >"$fixture_root/ac4-gate-cancelled-jobs-402.json" <<'JSON'
{"jobs":[{"name":"distribution-gate","conclusion":"cancelled"},{"name":"update-repos","conclusion":"success"},{"name":"label-sync","conclusion":"success"},{"name":"secrets-sync","conclusion":"success"}]}
JSON
cat >"$fixture_root/ac4-gate-cancelled-repositories.json" <<'JSON'
[{"name":"existing-repository","isArchived":false,"createdAt":"2026-12-18T10:00:00Z"}]
JSON

cat >"$fixture_root/ac4-gate-absent-runs.json" <<'JSON'
{"workflow_runs":[{"id":403,"run_started_at":"2026-12-19T12:00:00Z","head_sha":"BASELINE","conclusion":"success","status":"completed","created_at":"2026-12-19T12:00:01Z"}]}
JSON
cat >"$fixture_root/ac4-gate-absent-jobs-403.json" <<'JSON'
{"jobs":[{"name":"update-repos","conclusion":"success"},{"name":"label-sync","conclusion":"success"},{"name":"secrets-sync","conclusion":"success"}]}
JSON
cat >"$fixture_root/ac4-gate-absent-repositories.json" <<'JSON'
[{"name":"existing-repository","isArchived":false,"createdAt":"2026-12-18T10:00:00Z"}]
JSON

cat >"$fixture_root/ac5-no-qualifying-run-runs.json" <<'JSON'
{"workflow_runs":[]}
JSON
cat >"$fixture_root/ac5-no-qualifying-run-repositories.json" <<'JSON'
[]
JSON

cat >"$fixture_root/ac6-qualifying-baseline-no-change-runs.json" <<'JSON'
{"workflow_runs":[{"id":601,"run_started_at":"2026-12-19T12:00:00Z","head_sha":"BASELINE","conclusion":"failure","status":"completed","created_at":"2026-12-19T12:00:01Z"}]}
JSON
cat >"$fixture_root/ac6-qualifying-baseline-no-change-jobs-601.json" <<'JSON'
{"jobs":[{"name":"distribution-gate","conclusion":"success"},{"name":"update-repos","conclusion":"success"},{"name":"label-sync","conclusion":"success"},{"name":"secrets-sync","conclusion":"success"}]}
JSON
cat >"$fixture_root/ac6-qualifying-baseline-no-change-repositories.json" <<'JSON'
[{"name":"existing-repository","isArchived":false,"createdAt":"2026-12-18T10:00:00Z"}]
JSON

cat >"$fixture_root/ac7-new-repository-runs.json" <<'JSON'
{"workflow_runs":[{"id":701,"run_started_at":"2026-12-19T12:00:00Z","head_sha":"BASELINE","conclusion":"failure","status":"completed","created_at":"2026-12-19T12:00:01Z"}]}
JSON
cat >"$fixture_root/ac7-new-repository-jobs-701.json" <<'JSON'
{"jobs":[{"name":"distribution-gate","conclusion":"success"},{"name":"update-repos","conclusion":"success"},{"name":"label-sync","conclusion":"skipped"},{"name":"secrets-sync","conclusion":"success"}]}
JSON
cat >"$fixture_root/ac7-new-repository-repositories.json" <<'JSON'
[{"name":"new-repository","isArchived":false,"createdAt":"2026-12-20T10:00:00Z"}]
JSON

cat >"$fixture_root/ac8-created-before-run-started-after-created-runs.json" <<'JSON'
{"workflow_runs":[{"id":801,"run_started_at":"2026-12-19T14:02:00Z","head_sha":"BASELINE","conclusion":"failure","status":"completed","created_at":"2026-12-19T14:00:00Z"}]}
JSON
cat >"$fixture_root/ac8-created-before-run-started-after-created-jobs-801.json" <<'JSON'
{"jobs":[{"name":"distribution-gate","conclusion":"success"},{"name":"update-repos","conclusion":"success"},{"name":"label-sync","conclusion":"success"},{"name":"secrets-sync","conclusion":"success"}]}
JSON
cat >"$fixture_root/ac8-created-before-run-started-after-created-repositories.json" <<'JSON'
[{"name":"new-repository","isArchived":false,"createdAt":"2026-12-19T14:01:00Z"}]
JSON

passed=0
failed=0
cases=(
  'run-failure-with-successful-distribution-jobs|ac1-run-failure-with-successful-distribution-jobs|true|repository new-repository was created after 2026-12-19T10:00:01Z.'
  'newer-update-failure|ac2-newer-update-failure|true|repository new-repository was created after 2026-12-18T12:00:01Z.'
  'newer-label-failure|ac3-newer-label-failure|true|repository new-repository was created after 2026-12-18T12:00:01Z.'
  'distribution-gate-failure|ac4-gate-failure|true|no successful scheduled run'
  'distribution-gate-cancelled|ac4-gate-cancelled|true|no successful scheduled run'
  'distribution-gate-absent|ac4-gate-absent|true|no successful scheduled run'
  'no-qualifying-run|ac5-no-qualifying-run|true|no successful scheduled run'
  'qualifying-baseline-no-change|ac6-qualifying-baseline-no-change|false|Not distributing: no watched file changed since'
  'new-repository-after-baseline|ac7-new-repository|true|repository new-repository was created after 2026-12-19T12:00:01Z.'
  'created-before-run-started-after-created|ac8-created-before-run-started-after-created|true|repository new-repository was created after 2026-12-19T14:00:00Z.'
)
for test_name_case in "${cases[@]}"; do
  IFS='|' read -r test_name fixture_name expected_decision expected_message <<<"$test_name_case"
  run_case "$test_name" "$fixture_name" "$expected_decision" "$expected_message"
  case_status=$?
  if [ "$case_status" -eq 0 ]; then
    passed=$((passed + 1))
  else
    failed=$((failed + 1))
  fi
done

printf 'Passed: %d, Failed: %d\n' "$passed" "$failed"
[ "$failed" -eq 0 ]
