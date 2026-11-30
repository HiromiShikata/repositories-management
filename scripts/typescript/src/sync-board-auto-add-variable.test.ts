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
};

type WorkflowFixture = {
  name: string;
  enabled: boolean;
};

type Scenario = {
  workflows: WorkflowFixture[];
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
  'previous=""',
  'for argument in "$@"; do',
  '  case "$previous" in',
  '    --jq) jq_expression="$argument" ;;',
  '    --method) method="$argument" ;;',
  '    -f) case "$argument" in value=*) value="${argument#value=}" ;; esac ;;',
  '  esac',
  '  case "$argument" in repos/*) endpoint="$argument" ;; esac',
  '  previous="$argument"',
  'done',
  'emit() {',
  '  if [ -n "$jq_expression" ]; then jq -r "$jq_expression"; else cat; fi',
  '}',
  'if [ "$1" = "repo" ] && [ "$2" = "list" ]; then',
  '  cat "$state_directory/repositories.json" | emit',
  '  exit 0',
  'fi',
  'if [ "$1" = "api" ] && [ "$2" = "graphql" ]; then',
  '  cat "$state_directory/workflows.json" | emit',
  '  exit 0',
  'fi',
  'if [ "$1" = "api" ] && [ -n "$endpoint" ]; then',
  '  printf "%s %s\\n" "$method" "$endpoint" >> "$state_directory/calls.log"',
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
  variablesAfter: Record<string, string>;
};

type RunOptions = {
  useProjectNodeOverride: boolean;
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
              nodes: scenario.workflows,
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
          GH_TOKEN: 'stub-token',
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
