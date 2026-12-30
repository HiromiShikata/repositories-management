#!/usr/bin/env bash
set -uo pipefail

script_path="$(cd "$(dirname "$0")" && pwd)/common-file-sync-excluded-repo.sh"
failures=0

# Each case is "expected_exit_status|repository_name_argument". An empty name stands for a call with no argument.
cases=(
  "0|uminoseisaku-website"
  "1|repositories-management"
  "1|uminoseisaku-website-archive"
  "1|uminoseisaku"
  "2|"
)

for case_row in "${cases[@]}"; do
  expected="${case_row%%|*}"
  name="${case_row#*|}"
  if [ -z "$name" ]; then
    "$script_path" >/dev/null 2>&1
  else
    "$script_path" "$name" >/dev/null 2>&1
  fi
  actual=$?
  if [ "$actual" -ne "$expected" ]; then
    echo "FAIL: '$name' expected exit $expected but got $actual"
    failures=$((failures + 1))
  fi
done

if [ "$failures" -ne 0 ]; then
  exit 1
fi
echo "PASS: common-file-sync-excluded-repo"
