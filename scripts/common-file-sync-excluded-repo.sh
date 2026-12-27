#!/usr/bin/env bash
# Exits 0 when the named repository must not receive the common file sync, 1 otherwise.
set -euo pipefail

repository_name="${1:?repository name is required}"

case "$repository_name" in
  uminoseisaku-website)
    exit 0
    ;;
  *)
    exit 1
    ;;
esac
