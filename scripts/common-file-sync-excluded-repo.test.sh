#!/usr/bin/env bash
set -uo pipefail

script_path="$(cd "$(dirname "$0")" && pwd)/common-file-sync-excluded-repo.sh"
failures=0

expect_exit() {
  local expected="$1"
  local repository_name="$2"
  "$script_path" "$repository_name"
  local actual=$?
  if [ "$actual" -ne "$expected" ]; then
    echo "FAIL: '$repository_name' expected exit $expected but got $actual"
    failures=$((failures + 1))
  fi
}

expect_exit 0 uminoseisaku-website
expect_exit 1 repositories-management
expect_exit 1 uminoseisaku-website-archive
expect_exit 1 uminoseisaku

if [ "$failures" -ne 0 ]; then
  exit 1
fi
echo "PASS: common-file-sync-excluded-repo"
