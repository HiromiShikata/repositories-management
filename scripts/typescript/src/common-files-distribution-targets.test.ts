import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../common-files-distribution-targets.sh',
);

const owner = 'example-owner';
const ghToken = 'test-token';

const ghStubSource = `#!/usr/bin/env bash
set -uo pipefail

printf '%s\\t' "$GH_TOKEN" >> "$GH_CALL_LOG"
printf '%s\\t' "$@" >> "$GH_CALL_LOG"
printf '\\n' >> "$GH_CALL_LOG"

endpoint="$2"
repository="\${endpoint#repos/}"
repository="\${repository%%/actions/*}"
repository="\${repository#*/}"
outcome_line="$(awk -F '\\t' -v repository="$repository" '$1 == repository { print; exit }' "$GH_OUTCOMES_FILE")"
outcome="$(printf '%s' "$outcome_line" | cut -f2)"
value="$(printf '%s' "$outcome_line" | cut -f3-)"

case "$outcome" in
  success)
    printf '%s\\n' "$value"
    ;;
  not-found)
    printf '%s\\n' 'gh: Not Found (HTTP 404)' >&2
    exit 1
    ;;
  error)
    printf 'gh: Server Error (HTTP 500) for %s\\n' "$repository" >&2
    exit 1
    ;;
  *)
    printf 'gh: unexpected repository %s\\n' "$repository" >&2
    exit 1
    ;;
esac
`;

interface RepositoryOutcome {
  repository: string;
  outcome: 'success' | 'not-found' | 'error';
  value?: string;
}

interface ScriptRun {
  status: number | null;
  stdout: string;
  stderr: string;
  calls: string[][];
}

const sandboxDirectoriesPendingCleanup: string[] = [];

afterEach(() => {
  for (const sandbox of sandboxDirectoriesPendingCleanup) {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
  sandboxDirectoriesPendingCleanup.length = 0;
});

const runScript = (
  repositories: string[],
  outcomes: RepositoryOutcome[],
  argumentsOverride?: string[],
): ScriptRun => {
  const workingDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'common-files-distribution-targets-'),
  );
  sandboxDirectoriesPendingCleanup.push(workingDirectory);
  const stubDirectory = path.join(workingDirectory, 'bin');
  fs.mkdirSync(stubDirectory);
  fs.writeFileSync(path.join(stubDirectory, 'gh'), ghStubSource, {
    mode: 0o755,
  });
  const callLogPath = path.join(workingDirectory, 'gh-calls.log');
  const outcomesPath = path.join(workingDirectory, 'gh-outcomes.tsv');
  fs.writeFileSync(callLogPath, '');
  fs.writeFileSync(
    outcomesPath,
    outcomes
      .map(({ repository, outcome, value = '' }) =>
        [repository, outcome, value].join('\t'),
      )
      .join('\n'),
  );

  const result = spawnSync(scriptPath, argumentsOverride ?? [owner], {
    cwd: workingDirectory,
    encoding: 'utf8',
    input: repositories.join('\n') + (repositories.length > 0 ? '\n' : ''),
    env: {
      ...process.env,
      PATH: `${stubDirectory}:${process.env.PATH ?? ''}`,
      GH_TOKEN: ghToken,
      GH_CALL_LOG: callLogPath,
      GH_OUTCOMES_FILE: outcomesPath,
    },
  });

  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    calls: fs
      .readFileSync(callLogPath, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) =>
        line.split('\t').filter((argument) => argument.length > 0),
      ),
  };
};

const expectedCalls = (repositories: string[]): string[][] =>
  repositories.map((repository) => [
    ghToken,
    'api',
    `repos/${owner}/${repository}/actions/variables/COMMON_FILES_IN_REPOSITORY`,
    '--jq',
    '.value',
  ]);

describe('common-files-distribution-targets.sh', () => {
  test('filters repositories while preserving input order and reports skips', () => {
    const repositories = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
    const run = runScript(repositories, [
      { repository: 'alpha', outcome: 'success', value: 'true' },
      { repository: 'beta', outcome: 'not-found' },
      { repository: 'gamma', outcome: 'success', value: 'false' },
      { repository: 'delta', outcome: 'success', value: 'TRUE' },
      { repository: 'epsilon', outcome: 'success', value: 'pending' },
      { repository: 'zeta', outcome: 'success', value: '' },
    ]);

    expect(run.status).toBe(0);
    expect(run.stdout).toBe('beta\ngamma\ndelta\nepsilon\nzeta\n');
    expect(run.calls).toEqual(expectedCalls(repositories));
    expect(run.stderr).not.toContain('::error::');
    expect(run.stderr).toContain('alpha');
    for (const repository of ['beta', 'gamma', 'delta', 'epsilon', 'zeta']) {
      expect(run.stderr).not.toContain(repository);
    }
  });

  test('processes every repository and fails after an unreadable variable', () => {
    const repositories = ['unreadable', 'missing', 'owned', 'disabled'];
    const run = runScript(repositories, [
      { repository: 'unreadable', outcome: 'error' },
      { repository: 'missing', outcome: 'not-found' },
      { repository: 'owned', outcome: 'success', value: 'true' },
      { repository: 'disabled', outcome: 'success', value: 'false' },
    ]);

    expect(run.status).toBe(1);
    expect(run.stdout).toBe('missing\ndisabled\n');
    expect(run.calls).toEqual(expectedCalls(repositories));
    expect(run.stderr).toContain('::error::');
    expect(run.stderr).toContain('unreadable');
    expect(run.stderr).toContain('gh: Server Error (HTTP 500) for');
    expect(run.stderr).not.toContain('missing');
    expect(run.stderr).toContain('owned');
    expect(run.stderr).not.toContain('disabled');
  });

  test.each([
    { name: 'no repositories', repositories: [], outcomes: [] },
    {
      name: 'all variables are missing',
      repositories: ['alpha', 'beta'],
      outcomes: [
        { repository: 'alpha', outcome: 'not-found' as const },
        { repository: 'beta', outcome: 'not-found' as const },
      ],
    },
  ])(
    '$name succeeds without output on stderr',
    ({ repositories, outcomes }) => {
      const run = runScript(repositories, outcomes);

      expect(run.status).toBe(0);
      expect(run.stdout).toBe(
        repositories.length === 0 ? '' : `${repositories.join('\n')}\n`,
      );
      expect(run.stderr).toBe('');
      expect(run.calls).toEqual(expectedCalls(repositories));
    },
  );

  test.each([
    { name: 'no arguments', argumentsOverride: [] },
    { name: 'empty owner', argumentsOverride: [''] },
    { name: 'extra argument', argumentsOverride: [owner, 'extra'] },
  ])('$name prints usage and makes no gh calls', ({ argumentsOverride }) => {
    const run = runScript([], [], argumentsOverride);

    expect(run.status).toBe(2);
    expect(run.stdout).toBe('');
    expect(run.stderr).toMatch(
      /^usage: .*common-files-distribution-targets\.sh <owner>\n$/,
    );
    expect(run.calls).toEqual([]);
  });
});
