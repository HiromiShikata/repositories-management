#!/usr/bin/env bash
# Exit status: 0 when the named repository must not receive the common file sync,
# 1 when it is not excluded, 2 when the repository name is missing.
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: common-file-sync-excluded-repo.sh <repository-name>" >&2
  exit 2
fi

case "$1" in
  uminoseisaku-website)
    exit 0
    ;;
  *)
    exit 1
    ;;
esac
