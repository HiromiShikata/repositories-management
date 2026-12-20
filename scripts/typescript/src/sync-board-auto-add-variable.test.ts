import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const repositoryRoot = path.join(__dirname, '../../..');
const syncScriptPath = path.join(
  repositoryRoot,
  'scripts/sync-board-auto-add-variable.sh',
);

const autoAddPrefix = 'Auto-add to project ';

type RepositoryFixture = {
  name: string;
  isArchived: boolean;
  variable?: string;
  topics?: string[];
};

type WorkflowFixture = {
  name: string;
  enabled: boolean;
};

type BoardFixture = {
  closed: boolean;
  workflows: WorkflowFixture[];
  workflowsHasNextPage?: boolean;
};

type ProjectPageFixture = {
  boards: BoardFixture[];
};

type Scenario = {
  projectPages?: ProjectPageFixture[];
  workflows?: WorkflowFixture[];
  workflowsHasNextPage?: boolean;
  repositories: RepositoryFixture[];
  failingRepositories?: string[];
};

const ghStubSource = [
  '#!/usr/bin/env bash',
  'set -uo pipefail',
  'state_directory="$STUB_STATE_DIRECTORY"',
  'method="GET"',
  'endpoint=""',
  'jq_expression=""',
  'value=""',
  'cursor=""',
  'query=""',
  'previous=""',
  'for argument in "$@"; do',
  '  case "$previous" in',
  '    --jq) jq_expression="$argument" ;;',
  '    --method) method="$argument" ;;',
  '    -f|-F) case "$argument" in value=*) value="${argument#value=}" ;; cursor=*) cursor="${argument#cursor=}" ;; query=*) query="${argument#query=}" ;; esac ;;',
  '  esac',
  '  case "$argument" in repos/*) endpoint="$argument" ;; esac',
  '  previous="$argument"',
  'done',
  'emit() {',
  '  if [ -n "$jq_expression" ]; then jq -r "$jq_expression"; else cat; fi',
  '}',
  'if [ "$1" = "repo" ] && [ "$2" = "list" ]; then',
  '  printf "%s|%s\\n" repo-list "${GH_TOKEN:-}" >> "$state_directory/tokens.log"',
  '  cat "$state_directory/repositories.json" | emit',
  '  exit 0',
  'fi',
  'if [ "$1" = "api" ] && [ "$2" = "graphql" ]; then',
  '  if printf "%s" "$query" | grep -q repositoryOwner; then',
  '    printf "%s|%s\\n" owner-projects "${GH_TOKEN:-}" >> "$state_directory/tokens.log"',
  '    page="$cursor"',
  '    if [ -z "$page" ] || [ "$page" = "null" ]; then page="page-0"; fi',
  '    if [ ! -f "$state_directory/project-pages/$page.json" ]; then',
  '      echo "gh: Could not resolve to a node (HTTP 502)" >&2',
  '      exit 1',
  '    fi',
  '    cat "$state_directory/project-pages/$page.json" | emit',
  '    exit 0',
  '  fi',
  '  printf "%s|%s\\n" project-node "${GH_TOKEN:-}" >> "$state_directory/tokens.log"',
  '  cat "$state_directory/workflows.json" | emit',
  '  exit 0',
  'fi',
  'if [ "$1" = "api" ] && [ -n "$endpoint" ]; then',
  '  printf "%s %s\\n" "$method" "$endpoint" >> "$state_directory/calls.log"',
  '  printf "%s|%s\\n" "variable $method" "${GH_TOKEN:-}" >> "$state_directory/tokens.log"',
  '  repository="$(printf "%s" "$endpoint" | sed -E "s#^repos/[^/]+/([^/]+)/actions/variables.*#\\1#")"',
  '  if [ -f "$state_directory/failing-repositories.txt" ] && grep -qxF -- "$repository" "$state_directory/failing-repositories.txt"; then',
  '    echo "gh: Server Error (HTTP 500)" >&2',
  '    exit 1',
  '  fi',
  '  variable_file="$state_directory/variables/$repository"',
  '  case "$method" in',
  '    GET)',
  '      if [ -f "$variable_file" ]; then',
  '        printf "{\\"name\\":\\"BOARD_AUTO_ADD\\",\\"value\\":\\"%s\\"}" "$(cat "$variable_file")" | emit',
  '        exit 0',
  '      fi',
  '      echo "gh: Not Found (HTTP 404)" >&2',
  '      exit 1',
  '      ;;',
  '    POST|PATCH)',
  '      mkdir -p "$state_directory/variables"',
  '      printf "%s" "$value" > "$variable_file"',
  '      exit 0',
  '      ;;',
  '    DELETE)',
  '      rm -f "$variable_file"',
  '      exit 0',
  '      ;;',
  '  esac',
  'fi',
  'echo "unexpected gh invocation" >&2',
  'exit 1',
  '',
].join('\n');

type RunResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  calls: string[];
  tokens: TokenRecord[];
  variablesAfter: Record<string, string>;
};

// One line per gh invocation: the call category and the GH_TOKEN it ran with.
type TokenRecord = {
  category: string;
  token: string;
};

type TokenOverrides = {
  gh?: string;
  variable?: string;
  repoList?: string;
};

type RunOptions = {
  useProjectNodeOverride: boolean;
  tokens?: TokenOverrides;
};

const parseTokenRecord = (line: string): TokenRecord => {
  const separator = line.lastIndexOf('|');
  return {
    category: line.slice(0, separator),
    token: line.slice(separator + 1),
  };
};

const runSync = (
  scenario: Scenario,
  options: RunOptions = { useProjectNodeOverride: true },
): RunResult => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-auto-add-'));
  try {
    const binDirectory = path.join(directory, 'bin');
    const stateDirectory = path.join(directory, 'state');
    fs.mkdirSync(binDirectory);
    fs.mkdirSync(path.join(stateDirectory, 'variables'), { recursive: true });
    const projectPagesDirectory = path.join(stateDirectory, 'project-pages');
    fs.mkdirSync(projectPagesDirectory);
    (scenario.projectPages ?? []).forEach((page, index) => {
      const hasNextPage = index < (scenario.projectPages ?? []).length - 1;
      fs.writeFileSync(
        path.join(projectPagesDirectory, `page-${index}.json`),
        JSON.stringify({
          data: {
            repositoryOwner: {
              projectsV2: {
                pageInfo: {
                  hasNextPage,
                  endCursor: hasNextPage ? `page-${index + 1}` : null,
                },
                nodes: page.boards.map((board) => ({
                  closed: board.closed,
                  workflows: {
                    pageInfo: {
                      hasNextPage: board.workflowsHasNextPage ?? false,
                    },
                    nodes: board.workflows,
                  },
                })),
              },
            },
          },
        }),
      );
    });
    fs.writeFileSync(path.join(binDirectory, 'gh'), ghStubSource, {
      mode: 0o755,
    });
    fs.writeFileSync(
      path.join(stateDirectory, 'workflows.json'),
      JSON.stringify({
        data: {
          node: {
            workflows: {
              pageInfo: {
                hasNextPage: scenario.workflowsHasNextPage ?? false,
              },
              nodes: scenario.workflows ?? [],
            },
          },
        },
      }),
    );
    fs.writeFileSync(
      path.join(stateDirectory, 'repositories.json'),
      JSON.stringify(
        scenario.repositories.map((repository) => ({
          name: repository.name,
          isArchived: repository.isArchived,
          repositoryTopics: (repository.topics ?? []).map((topic) => ({
            name: topic,
          })),
        })),
      ),
    );
    for (const repository of scenario.repositories) {
      if (repository.variable !== undefined) {
        fs.writeFileSync(
          path.join(stateDirectory, 'variables', repository.name),
          repository.variable,
        );
      }
    }
    if (scenario.failingRepositories !== undefined) {
      fs.writeFileSync(
        path.join(stateDirectory, 'failing-repositories.txt'),
        scenario.failingRepositories.join('\n'),
      );
    }
    const result = spawnSync(
      'bash',
      ['--noprofile', '--norc', syncScriptPath],
      {
        encoding: 'utf8',
        cwd: repositoryRoot,
        env: {
          ...(options.useProjectNodeOverride
            ? { PROJECT_V2_NODE_ID: 'PVT_fixture-board' }
            : {}),
          PATH: `${binDirectory}:${process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin'}`,
          HOME: process.env.HOME ?? '/root',
          GH_TOKEN: options.tokens?.gh ?? 'stub-token',
          ...(options.tokens?.variable === undefined
            ? {}
            : { VARIABLE_TOKEN: options.tokens.variable }),
          ...(options.tokens?.repoList === undefined
            ? {}
            : { REPO_LIST_TOKEN: options.tokens.repoList }),
          ORG_NAME: 'HiromiShikata',
          STUB_STATE_DIRECTORY: stateDirectory,
        },
      },
    );
    const callsPath = path.join(stateDirectory, 'calls.log');
    const calls = fs.existsSync(callsPath)
      ? fs
          .readFileSync(callsPath, 'utf8')
          .split('\n')
          .filter((line) => line !== '')
      : [];
    const tokensPath = path.join(stateDirectory, 'tokens.log');
    const tokens = fs.existsSync(tokensPath)
      ? fs
          .readFileSync(tokensPath, 'utf8')
          .split('\n')
          .filter((line) => line !== '')
          .map(parseTokenRecord)
      : [];
    const variablesDirectory = path.join(stateDirectory, 'variables');
    const variablesAfter: Record<string, string> = {};
    for (const repositoryName of fs.readdirSync(variablesDirectory)) {
      variablesAfter[repositoryName] = fs.readFileSync(
        path.join(variablesDirectory, repositoryName),
        'utf8',
      );
    }
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      calls,
      tokens,
      variablesAfter,
    };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
};

const writeCalls = (calls: string[]): string[] =>
  calls.filter((call) => !call.startsWith('GET '));

const alpha = 'fixture-alpha-repository';
const beta = 'fixture-beta-repository';
const gamma = 'fixture-gamma-repository';
const delta = 'fixture-delta-repository';
const archived = 'fixture-archived-repository';

const mixedScenario: Scenario = {
  workflows: [
    { name: `${autoAddPrefix}${alpha}`, enabled: true },
    { name: `${autoAddPrefix}${beta}`, enabled: true },
    { name: `${autoAddPrefix}${gamma}`, enabled: false },
    { name: `${autoAddPrefix}${archived}`, enabled: true },
    { name: 'Item added to project', enabled: true },
  ],
  repositories: [
    { name: alpha, isArchived: false },
    { name: beta, isArchived: false, variable: 'false' },
    { name: gamma, isArchived: false, variable: 'true' },
    { name: delta, isArchived: false, variable: 'true' },
    { name: archived, isArchived: true },
  ],
};

describe('sync-board-auto-add-variable.sh sets BOARD_AUTO_ADD from the enabled auto-add workflows', () => {
  test('sets true for enabled auto-add repositories and deletes it everywhere else', () => {
    const result = runSync(mixedScenario);

    expect(result.status).toBe(0);
    expect(result.variablesAfter).toEqual({
      [alpha]: 'true',
      [beta]: 'true',
    });
    expect(writeCalls(result.calls).sort()).toEqual(
      [
        `DELETE repos/HiromiShikata/${delta}/actions/variables/BOARD_AUTO_ADD`,
        `DELETE repos/HiromiShikata/${gamma}/actions/variables/BOARD_AUTO_ADD`,
        `PATCH repos/HiromiShikata/${beta}/actions/variables/BOARD_AUTO_ADD`,
        `POST repos/HiromiShikata/${alpha}/actions/variables`,
      ].sort(),
    );
  });

  test('leaves an archived repository untouched even when its auto-add workflow is enabled', () => {
    const result = runSync(mixedScenario);

    expect(result.calls.filter((call) => call.includes(archived))).toEqual([]);
  });

  test('makes no writes on a second run once the variables match', () => {
    const firstRunVariables = runSync(mixedScenario).variablesAfter;
    const secondRunScenario: Scenario = {
      ...mixedScenario,
      repositories: mixedScenario.repositories.map((repository) => ({
        ...repository,
        variable: firstRunVariables[repository.name],
      })),
    };

    const result = runSync(secondRunScenario);

    expect(result.status).toBe(0);
    expect(writeCalls(result.calls)).toEqual([]);
    expect(result.stdout).toContain('variables already true: 2');
  });

  test('prints only counts and never a repository name', () => {
    const result = runSync(mixedScenario);

    expect(result.stdout).toContain('variables set to true: 2');
    expect(result.stdout).toContain('variables deleted: 2');
    const output = `${result.stdout}\n${result.stderr}`;
    for (const name of [alpha, beta, gamma, delta, archived]) {
      expect(output).not.toContain(name);
    }
  });

  test.each([
    {
      caseName: 'no enabled auto-add workflow exists',
      scenario: {
        workflows: [{ name: 'Item added to project', enabled: true }],
        repositories: [{ name: delta, isArchived: false, variable: 'true' }],
      },
    },
    {
      caseName: 'the workflow list has another page',
      scenario: {
        workflows: [{ name: `${autoAddPrefix}${alpha}`, enabled: true }],
        workflowsHasNextPage: true,
        repositories: [{ name: delta, isArchived: false, variable: 'true' }],
      },
    },
  ])(
    'refuses to change any variable when $caseName',
    ({ scenario }: { scenario: Scenario }) => {
      const result = runSync(scenario);

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('FATAL');
      expect(writeCalls(result.calls)).toEqual([]);
      expect(result.variablesAfter).toEqual({ [delta]: 'true' });
    },
  );

  test('continues past a failing repository and exits non-zero after reporting it', () => {
    const result = runSync({
      ...mixedScenario,
      failingRepositories: [beta],
    });

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain('failed: 1');
    expect(result.variablesAfter[alpha]).toBe('true');
    expect(result.variablesAfter[delta]).toBeUndefined();
    expect(result.variablesAfter[gamma]).toBeUndefined();
  });
});

const runAllOpenBoards = (scenario: Scenario): RunResult =>
  runSync(scenario, { useProjectNodeOverride: false });

const autoAdd = (
  repositoryName: string,
  enabled: boolean,
): WorkflowFixture => ({
  name: `${autoAddPrefix}${repositoryName}`,
  enabled,
});

describe('sync-board-auto-add-variable.sh reads every open project board when PROJECT_V2_NODE_ID is unset', () => {
  test('sets true for the auto-add repositories of all open boards and deletes it everywhere else', () => {
    const result = runAllOpenBoards({
      projectPages: [
        {
          boards: [
            {
              closed: false,
              workflows: [
                autoAdd(alpha, true),
                { name: 'Item added to project', enabled: true },
              ],
            },
            {
              closed: false,
              workflows: [autoAdd(beta, true), autoAdd(gamma, false)],
            },
          ],
        },
      ],
      repositories: [
        { name: alpha, isArchived: false },
        { name: beta, isArchived: false, variable: 'false' },
        { name: gamma, isArchived: false, variable: 'true' },
        { name: delta, isArchived: false, variable: 'true' },
        { name: archived, isArchived: true },
      ],
    });

    expect(result.status).toBe(0);
    expect(result.variablesAfter).toEqual({ [alpha]: 'true', [beta]: 'true' });
    expect(writeCalls(result.calls).sort()).toEqual(
      [
        `DELETE repos/HiromiShikata/${delta}/actions/variables/BOARD_AUTO_ADD`,
        `DELETE repos/HiromiShikata/${gamma}/actions/variables/BOARD_AUTO_ADD`,
        `PATCH repos/HiromiShikata/${beta}/actions/variables/BOARD_AUTO_ADD`,
        `POST repos/HiromiShikata/${alpha}/actions/variables`,
      ].sort(),
    );
    expect(result.stdout).toContain('open projects: 2');
  });

  test('reads every page of the owner project list before deciding', () => {
    const result = runAllOpenBoards({
      projectPages: [
        { boards: [{ closed: false, workflows: [autoAdd(alpha, true)] }] },
        { boards: [{ closed: false, workflows: [autoAdd(beta, true)] }] },
      ],
      repositories: [
        { name: alpha, isArchived: false },
        { name: beta, isArchived: false },
      ],
    });

    expect(result.status).toBe(0);
    expect(result.variablesAfter).toEqual({ [alpha]: 'true', [beta]: 'true' });
    expect(result.stdout).toContain('open projects: 2');
  });

  test('ignores a closed board even when its auto-add workflow is enabled', () => {
    const result = runAllOpenBoards({
      projectPages: [
        {
          boards: [
            { closed: false, workflows: [autoAdd(alpha, true)] },
            { closed: true, workflows: [autoAdd(delta, true)] },
          ],
        },
      ],
      repositories: [
        { name: alpha, isArchived: false },
        { name: delta, isArchived: false, variable: 'true' },
      ],
    });

    expect(result.status).toBe(0);
    expect(result.variablesAfter).toEqual({ [alpha]: 'true' });
    expect(result.stdout).toContain('open projects: 1');
  });

  test('counts a repository once when two open boards both enable its auto-add workflow', () => {
    const result = runAllOpenBoards({
      projectPages: [
        {
          boards: [
            { closed: false, workflows: [autoAdd(alpha, true)] },
            { closed: false, workflows: [autoAdd(alpha, true)] },
          ],
        },
      ],
      repositories: [{ name: alpha, isArchived: false }],
    });

    expect(result.status).toBe(0);
    expect(writeCalls(result.calls)).toEqual([
      `POST repos/HiromiShikata/${alpha}/actions/variables`,
    ]);
    expect(result.stdout).toContain('auto-add workflows enabled: 2');
    expect(result.stdout).toContain(
      'repositories with an auto-add workflow: 1',
    );
  });

  test('keeps PROJECT_V2_NODE_ID as an override that reads only that board', () => {
    const result = runSync(
      {
        workflows: [autoAdd(alpha, true)],
        projectPages: [
          { boards: [{ closed: false, workflows: [autoAdd(delta, true)] }] },
        ],
        repositories: [
          { name: alpha, isArchived: false },
          { name: delta, isArchived: false, variable: 'true' },
        ],
      },
      { useProjectNodeOverride: true },
    );

    expect(result.status).toBe(0);
    expect(result.variablesAfter).toEqual({ [alpha]: 'true' });
  });

  test.each([
    {
      caseName: 'only a closed board enables an auto-add workflow',
      projectPages: [
        { boards: [{ closed: true, workflows: [autoAdd(alpha, true)] }] },
      ],
    },
    {
      caseName: 'the open boards enable no auto-add workflow',
      projectPages: [
        {
          boards: [
            {
              closed: false,
              workflows: [{ name: 'Item added to project', enabled: true }],
            },
            { closed: false, workflows: [autoAdd(alpha, false)] },
          ],
        },
      ],
    },
    {
      caseName: 'an open board has more workflows than one page holds',
      projectPages: [
        {
          boards: [
            {
              closed: false,
              workflows: [autoAdd(alpha, true)],
              workflowsHasNextPage: true,
            },
          ],
        },
      ],
    },
  ])(
    'refuses to change any variable when $caseName',
    ({ projectPages }: { projectPages: ProjectPageFixture[] }) => {
      const result = runAllOpenBoards({
        projectPages,
        repositories: [{ name: delta, isArchived: false, variable: 'true' }],
      });

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('FATAL');
      expect(writeCalls(result.calls)).toEqual([]);
      expect(result.variablesAfter).toEqual({ [delta]: 'true' });
    },
  );

  test('fails loudly without changing anything when the owner project list cannot be read', () => {
    const result = runAllOpenBoards({
      repositories: [{ name: delta, isArchived: false, variable: 'true' }],
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('FATAL');
    expect(writeCalls(result.calls)).toEqual([]);
    expect(result.variablesAfter).toEqual({ [delta]: 'true' });
  });
});

const boardAutoAddTopic = 'board-auto-add';
const topicMarked = 'fixture-topic-repository';
const topicArchived = 'fixture-topic-archived-repository';
const topicScenario = (repositories: RepositoryFixture[]): Scenario => ({
  workflows: [{ name: `${autoAddPrefix}${alpha}`, enabled: true }],
  repositories: [{ name: alpha, isArchived: false }, ...repositories],
});

describe('sync-board-auto-add-variable.sh also sets BOARD_AUTO_ADD for repositories carrying the board-auto-add topic', () => {
  test('sets true for a topic-marked repository that has no auto-add workflow', () => {
    const result = runSync(
      topicScenario([
        { name: topicMarked, isArchived: false, topics: [boardAutoAddTopic] },
      ]),
    );

    expect(result.status).toBe(0);
    expect(result.variablesAfter).toEqual({
      [alpha]: 'true',
      [topicMarked]: 'true',
    });
    expect(writeCalls(result.calls).sort()).toEqual(
      [
        `POST repos/HiromiShikata/${alpha}/actions/variables`,
        `POST repos/HiromiShikata/${topicMarked}/actions/variables`,
      ].sort(),
    );
    expect(result.stdout).toContain(
      'repositories with the board-auto-add topic: 1',
    );
  });

  test('deletes the variable from a repository with neither an auto-add workflow nor the topic', () => {
    const result = runSync(
      topicScenario([
        {
          name: delta,
          isArchived: false,
          variable: 'true',
          topics: ['unrelated-topic'],
        },
      ]),
    );

    expect(result.status).toBe(0);
    expect(writeCalls(result.calls).sort()).toEqual(
      [
        `DELETE repos/HiromiShikata/${delta}/actions/variables/BOARD_AUTO_ADD`,
        `POST repos/HiromiShikata/${alpha}/actions/variables`,
      ].sort(),
    );
    expect(result.variablesAfter).toEqual({ [alpha]: 'true' });
  });

  test('ignores an archived repository carrying the topic', () => {
    const result = runSync(
      topicScenario([
        {
          name: topicArchived,
          isArchived: true,
          variable: 'true',
          topics: [boardAutoAddTopic],
        },
      ]),
    );

    expect(result.status).toBe(0);
    expect(result.calls.filter((call) => call.includes(topicArchived))).toEqual(
      [],
    );
    expect(result.variablesAfter[topicArchived]).toBe('true');
  });

  test('counts a repository once when it has both the topic and an enabled auto-add workflow', () => {
    const result = runSync({
      workflows: [{ name: `${autoAddPrefix}${alpha}`, enabled: true }],
      repositories: [
        { name: alpha, isArchived: false, topics: [boardAutoAddTopic] },
      ],
    });

    expect(result.status).toBe(0);
    expect(writeCalls(result.calls)).toEqual([
      `POST repos/HiromiShikata/${alpha}/actions/variables`,
    ]);
    expect(result.stdout).toContain(
      'repositories with an auto-add workflow: 1',
    );
    expect(result.stdout).toContain(
      'repositories with the board-auto-add topic: 1',
    );
  });

  test('prints counts only and never the name of a topic-marked repository', () => {
    const result = runSync(
      topicScenario([
        { name: topicMarked, isArchived: false, topics: [boardAutoAddTopic] },
      ]),
    );

    const output = `${result.stdout}\n${result.stderr}`;
    expect(output).not.toContain(topicMarked);
    expect(output).not.toContain(alpha);
  });

  test('keeps the zero-auto-add guard when only the topic marks repositories', () => {
    const result = runSync({
      workflows: [{ name: 'Item added to project', enabled: true }],
      repositories: [
        { name: topicMarked, isArchived: false, topics: [boardAutoAddTopic] },
        { name: delta, isArchived: false, variable: 'true' },
      ],
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('FATAL');
    expect(writeCalls(result.calls)).toEqual([]);
    expect(result.variablesAfter).toEqual({ [delta]: 'true' });
  });
});

const ownerTokenSentinel = 'owner-token-sentinel';
const variableTokenSentinel = 'variable-token-sentinel';
const repositoryListTokenSentinel = 'repository-list-token-sentinel';
const separateTokens: TokenOverrides = {
  gh: ownerTokenSentinel,
  variable: variableTokenSentinel,
  repoList: repositoryListTokenSentinel,
};

describe('sync-board-auto-add-variable.sh authenticates each call with the token its role needs', () => {
  test('every repository variable read, create, update and delete authenticates with the variable token', () => {
    const result = runSync(mixedScenario, {
      useProjectNodeOverride: true,
      tokens: separateTokens,
    });

    expect(result.status).toBe(0);
    const variableRecords = result.tokens.filter((record) =>
      record.category.startsWith('variable '),
    );
    expect(new Set(variableRecords.map((record) => record.category))).toEqual(
      new Set([
        'variable GET',
        'variable POST',
        'variable PATCH',
        'variable DELETE',
      ]),
    );
    for (const record of variableRecords) {
      expect(record.token).toBe(variableTokenSentinel);
    }
  });

  test('the owner project board reads authenticate with GH_TOKEN', () => {
    const result = runSync(
      {
        projectPages: [
          {
            boards: [
              {
                closed: false,
                workflows: [autoAdd(alpha, true)],
              },
            ],
          },
        ],
        repositories: [{ name: alpha, isArchived: false }],
      },
      { useProjectNodeOverride: false, tokens: separateTokens },
    );

    expect(result.status).toBe(0);
    const ownerRecords = result.tokens.filter(
      (record) => record.category === 'owner-projects',
    );
    expect(ownerRecords).toHaveLength(1);
    for (const record of ownerRecords) {
      expect(record.token).toBe(ownerTokenSentinel);
    }
  });

  test('the single project board read authenticates with GH_TOKEN', () => {
    const result = runSync(mixedScenario, {
      useProjectNodeOverride: true,
      tokens: separateTokens,
    });

    const projectRecords = result.tokens.filter(
      (record) => record.category === 'project-node',
    );
    expect(projectRecords).toHaveLength(1);
    for (const record of projectRecords) {
      expect(record.token).toBe(ownerTokenSentinel);
    }
  });

  test('the repository list read authenticates with REPO_LIST_TOKEN', () => {
    const result = runSync(mixedScenario, {
      useProjectNodeOverride: true,
      tokens: separateTokens,
    });

    const repoListRecords = result.tokens.filter(
      (record) => record.category === 'repo-list',
    );
    expect(repoListRecords).toHaveLength(1);
    for (const record of repoListRecords) {
      expect(record.token).toBe(repositoryListTokenSentinel);
    }
  });

  test('the variable calls fall back to GH_TOKEN when VARIABLE_TOKEN is not set', () => {
    const result = runSync(mixedScenario, {
      useProjectNodeOverride: true,
      tokens: { gh: ownerTokenSentinel },
    });

    const variableRecords = result.tokens.filter((record) =>
      record.category.startsWith('variable '),
    );
    expect(variableRecords.length).toBeGreaterThan(0);
    for (const record of variableRecords) {
      expect(record.token).toBe(ownerTokenSentinel);
    }
  });
});
