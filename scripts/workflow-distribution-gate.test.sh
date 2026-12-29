#!/usr/bin/env bash
set -uo pipefail

script_path="$(cd "$(dirname "$0")" && pwd)/workflow-distribution-gate.sh"
test_root="$(mktemp -d)"
trap 'python3 - "$test_root" <<"PY"
import shutil, sys
shutil.rmtree(sys.argv[1], ignore_errors=True)
PY' EXIT
fake_bin="$test_root/bin"
mkdir -p "$fake_bin"
cat >"$fake_bin/gh" <<'FAKE_GH'
#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = api ]; then
  shift
  endpoint=""
  jq_filter='.'
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --jq) jq_filter="$2"; shift 2 ;;
      --*) shift ;;
      *) endpoint="$1"; shift ;;
    esac
  done
  if [[ "$endpoint" == */actions/workflows/*/runs?event=schedule\&per_page=100 ]]; then
    jq -r "$jq_filter" "$GH_RUNS"
  else
    run_id="${endpoint##*/actions/runs/}"
    run_id="${run_id%%/*}"
    jq -r "$jq_filter" "$GH_JOBS_DIR/jobs-$run_id.json"
  fi
elif [ "$1" = repo ] && [ "$2" = list ]; then
  cat "$GH_REPOSITORIES"
fi
FAKE_GH
chmod +x "$fake_bin/gh"

run_case() {
  local name="$1" jobs="$2" changed="$3" expected="$4"
  local repo="$test_root/$name" jobs_dir="$test_root/$name-jobs" output="$test_root/$name-output"
  mkdir -p "$repo/.github/workflows" "$jobs_dir"
  git -C "$repo" init -q -b main
  git -C "$repo" config user.name Test
  git -C "$repo" config user.email test@example.com
  printf 'name: test\n' > "$repo/.github/workflows/repositories-management.yml"
  git -C "$repo" add . && git -C "$repo" commit -q -m baseline
  if [ "$changed" = true ]; then
    printf 'changed\n' > "$repo/labels.yaml"
    git -C "$repo" add labels.yaml && git -C "$repo" commit -q -m changed
  fi
  local sha
  sha="$(git -C "$repo" rev-parse HEAD~$([ "$changed" = true ] && echo 1 || echo 0))"
  printf '{"workflow_runs":[{"id":1,"created_at":"2026-12-19T10:00:00Z","head_sha":"%s"}]}\n' "$sha" > "$test_root/$name-runs.json"
  printf '%s\n' "$jobs" > "$jobs_dir/jobs-1.json"
  printf '[]\n' > "$test_root/$name-repositories.json"
  : > "$output"
  PATH="$fake_bin:$PATH" GH_RUNS="$test_root/$name-runs.json" GH_JOBS_DIR="$jobs_dir" GH_REPOSITORIES="$test_root/$name-repositories.json" \
    GATE_EVENT_NAME=schedule GATE_UTC_WEEKDAY=2 GATE_REPOSITORY=owner/repository GATE_REPOSITORY_LIST_TOKEN=token \
    GATE_WORKFLOW_FILE=.github/workflows/repositories-management.yml GITHUB_OUTPUT="$output" "$script_path" >/dev/null
  [ "$(cat "$output")" = "distribute=$expected" ]
}

run_case success '{"jobs":[{"name":"distribution-gate","conclusion":"success"},{"name":"label-sync","conclusion":"success"},{"name":"secrets-sync","conclusion":"skipped"}]}' true true
run_case failure '{"jobs":[{"name":"distribution-gate","conclusion":"success"},{"name":"label-sync","conclusion":"cancelled"},{"name":"secrets-sync","conclusion":"success"}]}' true true
run_case fixed-change '{"jobs":[{"name":"distribution-gate","conclusion":"success"},{"name":"label-sync","conclusion":"success"},{"name":"secrets-sync","conclusion":"success"}]}' true true
run_case no-change '{"jobs":[{"name":"distribution-gate","conclusion":"success"},{"name":"label-sync","conclusion":"success"},{"name":"secrets-sync","conclusion":"success"}]}' false false
printf 'Passed: 4, Failed: 0\n'
