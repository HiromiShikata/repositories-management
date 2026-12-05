import { spawnSync } from 'child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/add-url-item-to-project-board.sh',
);

const runCase = (
  graphqlBody: string,
  graphqlStatus: string,
  statusUpdateBody?: string,
  statusUpdateStatus?: string,
) => {
  const directory = mkdtempSync(
    path.join(tmpdir(), 'add-url-item-to-project-board-'),
  );
  const binDirectory = path.join(directory, 'bin');
  const curlPath = path.join(binDirectory, 'curl');
  const graphqlCallCounterPath = path.join(directory, 'graphql-call-counter');
  mkdirSync(binDirectory);
  writeFileSync(graphqlCallCounterPath, '0');
  writeFileSync(
    curlPath,
    `#!/usr/bin/env bash
set -e
url=""
has_write=false
graphql_call_counter_path='${graphqlCallCounterPath}'
for arg in "$@"; do
  [ "$arg" = "-w" ] && has_write=true
  [[ "$arg" == https://api.github.com/graphql ]] && url="$arg"
done
if [[ "$*" == *"/actions/variables/"* ]]; then
  if [ -n '${statusUpdateBody ?? ''}' ]; then printf '{"value":"VALUE"}\\n200'; else printf '{"message":"not found"}\\n404'; fi
elif [ "$url" = "https://api.github.com/graphql" ]; then
  graphql_call=$(cat "$graphql_call_counter_path")
  graphql_call=$((graphql_call + 1))
  printf '%s' "$graphql_call" > "$graphql_call_counter_path"
  if [ "$graphql_call" -eq 1 ]; then
    if $has_write; then printf '%s\\n%s' '${graphqlBody}' '${graphqlStatus}'; else printf '%s' '${graphqlBody}'; fi
  elif $has_write; then
    printf '%s\\n%s' '${statusUpdateBody ?? ''}' '${statusUpdateStatus ?? ''}'
  else
    printf '%s' '${statusUpdateBody ?? ''}'
  fi
else
  printf '{"node_id":"NODE_ID"}\\n200'
fi
`,
    { mode: 0o755 },
  );
  try {
    return spawnSync(
      'bash',
      [scriptPath, 'https://github.com/owner/repository/issues/1'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDirectory}:${process.env.PATH ?? ''}`,
          GH_TOKEN: 'token',
          ...(statusUpdateStatus
            ? { SET_STATUS_WHEN_ADDED_BY_URL: 'true' }
            : {}),
        },
      },
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

describe('add-url-item-to-project-board.sh GraphQL add response', () => {
  test('accepts a successful add response', () => {
    const result = runCase(
      '{"data":{"addProjectV2ItemById":{"item":{"id":"ITEM_ID"}}}}',
      '200',
    );
    expect(result.status).toBe(0);
  });

  test.each([
    [
      'rejects a non-2xx GraphQL response',
      '{"message":"rate limit exceeded"}',
      '500',
    ],
    [
      'rejects a GraphQL errors response',
      '{"errors":[{"message":"forbidden"}]}',
      '200',
    ],
    [
      'rejects a response without the added item id',
      '{"data":{"addProjectV2ItemById":{"item":null}}}',
      '200',
    ],
  ])('%s', (_name, body, status) => {
    const result = runCase(body, status);
    expect(result.status).not.toBe(0);
    expect(result.stderr + result.stdout).toMatch(
      /GraphQL|item id|HTTP|rate limit|forbidden/i,
    );
  });

  test('rejects a non-2xx status-update response without GraphQL errors', () => {
    const result = runCase(
      '{"data":{"addProjectV2ItemById":{"item":{"id":"ITEM_ID"}}}}',
      '200',
      '{"message":"rate limit exceeded"}',
      '403',
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr + result.stdout).toMatch(/GraphQL|HTTP|rate limit/i);
  });

  test('rejects a status-update response without the updated item id', () => {
    const result = runCase(
      '{"data":{"addProjectV2ItemById":{"item":{"id":"ITEM_ID"}}}}',
      '200',
      '{"data":{"updateProjectV2ItemFieldValue":{"projectV2Item":null}}}',
      '200',
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr + result.stdout).toMatch(/GraphQL|item id|status/i);
  });

  test('accepts a successful status-update response', () => {
    const result = runCase(
      '{"data":{"addProjectV2ItemById":{"item":{"id":"ITEM_ID"}}}}',
      '200',
      '{"data":{"updateProjectV2ItemFieldValue":{"projectV2Item":{"id":"ITEM_ID"}}}}',
      '200',
    );
    expect(result.status).toBe(0);
  });
});
