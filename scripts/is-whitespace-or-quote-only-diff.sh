#!/usr/bin/env bash
set -euo pipefail

removed=$(mktemp)
added=$(mktemp)
input=$(mktemp)
trap 'rm -f "$removed" "$added" "$input"' EXIT
cat > "$input"
grep '^-' "$input" | grep -v '^--- ' | sed 's/^-//' | sed -E "s/(['\"]).*\\1/Q/g; s/[[:space:]]+/Q/g" > "$removed" || true
grep '^+' "$input" | grep -v '^+++ ' | sed 's/^+//' | sed -E "s/(['\"]).*\\1/Q/g; s/[[:space:]]+/Q/g" > "$added" || true
cmp -s "$removed" "$added"
