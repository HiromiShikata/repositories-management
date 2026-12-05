import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/add-url-item-to-project-board.sh',
);

const runCase = (graphqlBody: string, graphqlStatus: string) => {
  const directory = mkdtempSync(
    path.join(tmpdir(), 'add-url-item-to-project-board-'),
  );
  const binDirectory = path.join(directory, 'bin');
  const curlPath = path.join(binDirectory, 'curl');
  require('fs').mkdirSync(binDirectory);
  writeFileSync(
    curlPath,
    `#!/usr/bin/env bash
set -e
url=""
has_write=false
for arg in "$@"; do
  [ "$arg" = "-w" ] && has_write=true
  [[ "$arg" == https://api.github.com/graphql ]] && url="$arg"
done
if [[ "$*" == *"/actions/variables/"* ]]; then
  printf '{"message":"not found"}\\n404'
elif [ "$url" = "https://api.github.com/graphql" ]; then
  if $has_write; then printf '%s\\n%s' '${graphqlBody}' '${graphqlStatus}'; else printf '%s' '${graphqlBody}'; fi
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
});
