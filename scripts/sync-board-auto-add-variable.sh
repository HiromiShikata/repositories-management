#!/usr/bin/env bash
# Sets the repository variable BOARD_AUTO_ADD to true in every non-archived repository of the owner that has an
# enabled built-in "Auto-add to project <repository name>" workflow on any OPEN project board of the owner, and deletes
# the variable everywhere else. Closed boards are ignored. The umino-project workflow reads it to skip issues the
# board already adds.
# Inputs, read from the environment:
#   GH_TOKEN           required; token with read access to the owner's projects and write access to repository variables
#   ORG_NAME           owner (a user or an organization) whose repositories and projects are configured; default HiromiShikata
#   PROJECT_V2_NODE_ID optional; when set, only that one project board is read instead of every open board
# Logs counts only. Repository names are never printed, because the logs of a public repository are public.
set -euo pipefail

: "${GH_TOKEN:?GH_TOKEN is not set}"
ORG_NAME="${ORG_NAME:-HiromiShikata}"
PROJECT_V2_NODE_ID="${PROJECT_V2_NODE_ID:-}"
VARIABLE_NAME=BOARD_AUTO_ADD
AUTO_ADD_WORKFLOW_PREFIX="Auto-add to project "

fail_with_message() {
  echo "FATAL: $1" >&2
  exit 1
}

# BOARD_WORKFLOWS is a JSON array with the workflows connection ({pageInfo, nodes}) of every board that is read.
BOARD_WORKFLOWS='[]'
OPEN_BOARD_COUNT=0

if [ -n "$PROJECT_V2_NODE_ID" ]; then
  WORKFLOWS_JSON=$(gh api graphql \
    -f query="query(\$id: ID!) { node(id: \$id) { ... on ProjectV2 { workflows(first: 100) { pageInfo { hasNextPage } nodes { name enabled } } } } }" \
    -f id="$PROJECT_V2_NODE_ID" \
    --jq '.data.node.workflows') || fail_with_message "could not read the workflows of the project board"
  BOARD_WORKFLOWS=$(jq -c '[.]' <<< "$WORKFLOWS_JSON") || fail_with_message "could not read the workflows of the project board"
  OPEN_BOARD_COUNT=1
else
  # shellcheck disable=SC2016 # the GraphQL variables are not shell variables
  PROJECTS_QUERY='query($login: String!, $cursor: String) { repositoryOwner(login: $login) { ... on User { projectsV2(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { closed workflows(first: 100) { pageInfo { hasNextPage } nodes { name enabled } } } } } ... on Organization { projectsV2(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { closed workflows(first: 100) { pageInfo { hasNextPage } nodes { name enabled } } } } } } }'
  CURSOR=""
  while :; do
    if [ -z "$CURSOR" ]; then
      CURSOR_ARGUMENT=(-F cursor=null)
    else
      CURSOR_ARGUMENT=(-f cursor="$CURSOR")
    fi
    PAGE_JSON=$(gh api graphql -f query="$PROJECTS_QUERY" -f login="$ORG_NAME" "${CURSOR_ARGUMENT[@]}" \
      --jq '.data.repositoryOwner.projectsV2') || fail_with_message "could not list the projects of the owner"
    if ! jq -e '.nodes | type == "array"' > /dev/null 2>&1 <<< "$PAGE_JSON"; then
      fail_with_message "could not read the projects of the owner"
    fi
    PAGE_BOARD_WORKFLOWS=$(jq -c '[.nodes[] | select(.closed == false) | .workflows]' <<< "$PAGE_JSON") \
      || fail_with_message "could not read the projects of the owner"
    BOARD_WORKFLOWS=$(jq -c --argjson accumulated "$BOARD_WORKFLOWS" '$accumulated + .' <<< "$PAGE_BOARD_WORKFLOWS") \
      || fail_with_message "could not read the projects of the owner"
    OPEN_BOARD_COUNT=$((OPEN_BOARD_COUNT + $(jq 'length' <<< "$PAGE_BOARD_WORKFLOWS")))
    if [ "$(jq -r '.pageInfo.hasNextPage' <<< "$PAGE_JSON")" != "true" ]; then
      break
    fi
    CURSOR=$(jq -r '.pageInfo.endCursor // ""' <<< "$PAGE_JSON")
    if [ -z "$CURSOR" ]; then
      fail_with_message "the owner project list reports another page but no cursor to read it"
    fi
  done
fi

if [ "$(jq -r 'any(.[]; .pageInfo.hasNextPage)' <<< "$BOARD_WORKFLOWS")" != "false" ]; then
  fail_with_message "an open project board has more workflows than one page holds, so the set cannot be read completely"
fi

AUTO_ADD_COUNT=$(jq -r --arg prefix "$AUTO_ADD_WORKFLOW_PREFIX" \
  '[.[].nodes[] | select(.enabled == true) | .name | select(startswith($prefix))] | length' \
  <<< "$BOARD_WORKFLOWS")
if [ "$AUTO_ADD_COUNT" -eq 0 ]; then
  fail_with_message "no enabled auto-add workflow was found on the open project boards, so the variables would all be deleted; refusing to change anything"
fi
AUTO_ADD_REPOSITORIES=$(jq -r --arg prefix "$AUTO_ADD_WORKFLOW_PREFIX" \
  '[.[].nodes[] | select(.enabled == true) | .name | select(startswith($prefix)) | ltrimstr($prefix)] | unique | .[]' \
  <<< "$BOARD_WORKFLOWS")

REPOSITORY_NAMES=$(gh repo list "$ORG_NAME" --limit 1000 --json name,isArchived \
  --jq '.[] | select(.isArchived == false) | .name') || fail_with_message "could not list the repositories of the owner"

CONSIDERED_COUNT=0
AUTO_ADD_MATCHED_COUNT=0
SET_COUNT=0
ALREADY_TRUE_COUNT=0
DELETED_COUNT=0
FAILED_COUNT=0

for REPOSITORY_NAME in $REPOSITORY_NAMES; do
  CONSIDERED_COUNT=$((CONSIDERED_COUNT + 1))
  WANTED="false"
  if grep -qxF -- "$REPOSITORY_NAME" <<< "$AUTO_ADD_REPOSITORIES"; then
    WANTED="true"
    AUTO_ADD_MATCHED_COUNT=$((AUTO_ADD_MATCHED_COUNT + 1))
  fi

  CURRENT_ERROR_FILE=$(mktemp)
  if CURRENT_VALUE=$(gh api "repos/$ORG_NAME/$REPOSITORY_NAME/actions/variables/$VARIABLE_NAME" --jq '.value' 2> "$CURRENT_ERROR_FILE"); then
    CURRENT_STATE="present"
  elif grep -q 'HTTP 404' "$CURRENT_ERROR_FILE"; then
    CURRENT_STATE="absent"
  else
    echo "WARNING: could not read $VARIABLE_NAME of a repository ($(grep -oE 'HTTP [0-9]+' "$CURRENT_ERROR_FILE" | head -n1 || echo 'no HTTP status'))" >&2
    FAILED_COUNT=$((FAILED_COUNT + 1))
    rm -f "$CURRENT_ERROR_FILE"
    continue
  fi
  rm -f "$CURRENT_ERROR_FILE"

  WRITE_ERROR_FILE=$(mktemp)
  if [ "$WANTED" = "true" ]; then
    if [ "$CURRENT_STATE" = "present" ] && [ "$CURRENT_VALUE" = "true" ]; then
      ALREADY_TRUE_COUNT=$((ALREADY_TRUE_COUNT + 1))
      rm -f "$WRITE_ERROR_FILE"
      continue
    fi
    if [ "$CURRENT_STATE" = "absent" ]; then
      WRITE_COMMAND=(gh api --method POST "repos/$ORG_NAME/$REPOSITORY_NAME/actions/variables" -f name="$VARIABLE_NAME" -f value=true)
    else
      WRITE_COMMAND=(gh api --method PATCH "repos/$ORG_NAME/$REPOSITORY_NAME/actions/variables/$VARIABLE_NAME" -f value=true)
    fi
    if "${WRITE_COMMAND[@]}" > /dev/null 2> "$WRITE_ERROR_FILE"; then
      SET_COUNT=$((SET_COUNT + 1))
    else
      echo "WARNING: could not set $VARIABLE_NAME ($(grep -oE 'HTTP [0-9]+' "$WRITE_ERROR_FILE" | head -n1 || echo 'no HTTP status'))" >&2
      FAILED_COUNT=$((FAILED_COUNT + 1))
    fi
  else
    if [ "$CURRENT_STATE" = "absent" ]; then
      rm -f "$WRITE_ERROR_FILE"
      continue
    fi
    if gh api --method DELETE "repos/$ORG_NAME/$REPOSITORY_NAME/actions/variables/$VARIABLE_NAME" > /dev/null 2> "$WRITE_ERROR_FILE"; then
      DELETED_COUNT=$((DELETED_COUNT + 1))
    else
      echo "WARNING: could not delete $VARIABLE_NAME ($(grep -oE 'HTTP [0-9]+' "$WRITE_ERROR_FILE" | head -n1 || echo 'no HTTP status'))" >&2
      FAILED_COUNT=$((FAILED_COUNT + 1))
    fi
  fi
  rm -f "$WRITE_ERROR_FILE"
done

echo "open projects: $OPEN_BOARD_COUNT"
echo "auto-add workflows enabled: $AUTO_ADD_COUNT"
echo "non-archived repositories: $CONSIDERED_COUNT"
echo "repositories with an auto-add workflow: $AUTO_ADD_MATCHED_COUNT"
echo "variables set to true: $SET_COUNT"
echo "variables already true: $ALREADY_TRUE_COUNT"
echo "variables deleted: $DELETED_COUNT"
echo "failed: $FAILED_COUNT"

if [ "$FAILED_COUNT" -gt 0 ]; then
  fail_with_message "$FAILED_COUNT repository variable operation(s) failed"
fi
