import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../branch-protection-required-contexts.sh',
);

const owner = 'HiromiShikata';
const repositoryName = 'managed-repo';
const repository = `${owner}/${repositoryName}`;
const variableName = 'PULL_REQUEST_CHECKS_IN_REPOSITORY_CI';
const variableEndpoint = `repos/${repository}/actions/variables/${variableName}`;

const defaultContexts: string[] = [];
const repositoryCiContexts = ['ci'];

const notFoundError = 'gh: Not Found (HTTP 404)';
const serverError = 'gh: Server Error (HTTP 500)';
const forbiddenError = 'gh: Must have admin rights to Repository. (HTTP 403)';
const networkError = 'gh: error connecting to api.github.com';

const ghStubSource = `#!/usr/bin/env bash
set -uo pipefail

printf '%s\\n' "$*" >> "$GH_CALL_LOG"

jq_expression=""
previous_argument=""
for argument in "$@"; do
  if [ "$previous_argument" = "--jq" ] || [ "$previous_argument" = "-q" ]; then
    jq_expression="$argument"
  fi
  previous_argument="$argument"
done

if [ "$GH_STUB_OUTCOME" = "failure" ]; then
  printf '%s\\n' "$GH_STUB_ERROR" >&2
  exit 1
fi

if [ -n "$jq_expression" ]; then
  printf '%s\\n' "$GH_STUB_BODY" | jq -r "$jq_expression"
else
  printf '%s\\n' "$GH_STUB_BODY"
fi
exit 0
`;

type StubResponse =
  { outcome: 'success'; body: string } | { outcome: 'failure'; error: string };

interface ScriptRun {
  status: number | null;
  stdout: string;
  stderr: string;
  calls: string[];
}

const sandboxDirectoriesPendingCleanup: string[] = [];

afterEach(() => {
  for (const sandbox of sandboxDirectoriesPendingCleanup) {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
  sandboxDirectoriesPendingCleanup.length = 0;
});

const variableBody = (value: string): string =>
  JSON.stringify({ name: variableName, value });

const runScript = (
  args: string[],
  response: StubResponse,
  environmentOverrides: NodeJS.ProcessEnv = {},
): ScriptRun => {
  const workingDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'branch-protection-required-contexts-'),
  );
  sandboxDirectoriesPendingCleanup.push(workingDirectory);
  const stubDirectory = path.join(workingDirectory, 'bin');
  fs.mkdirSync(stubDirectory);
  fs.writeFileSync(path.join(stubDirectory, 'gh'), ghStubSource, {
    mode: 0o755,
  });
  const callLogPath = path.join(workingDirectory, 'gh-calls.log');
  fs.writeFileSync(callLogPath, '');

  const result = spawnSync('bash', [scriptPath, ...args], {
    cwd: workingDirectory,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${stubDirectory}:${process.env.PATH ?? ''}`,
      GH_CALL_LOG: callLogPath,
      GH_STUB_OUTCOME: response.outcome,
      GH_STUB_BODY: response.outcome === 'success' ? response.body : '',
      GH_STUB_ERROR: response.outcome === 'failure' ? response.error : '',
      ...environmentOverrides,
    },
  });

  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    calls: fs
      .readFileSync(callLogPath, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0),
  };
};

const stdoutLines = (run: ScriptRun): string[] =>
  run.stdout.split('\n').filter((line) => line.length > 0);

describe('branch-protection-required-contexts.sh', () => {
  test('prints required contexts, exiting 3 only for an empty result with no existing contexts', () => {
    const cases: {
      name: string;
      value: string;
      expectedLines: string[];
    }[] = [
      {
        name: 'value is exactly true',
        value: 'true',
        expectedLines: repositoryCiContexts,
      },
      {
        name: 'value is pending',
        value: 'pending',
        expectedLines: repositoryCiContexts,
      },
      {
        name: 'value is false',
        value: 'false',
        expectedLines: defaultContexts,
      },
      {
        name: 'value is empty',
        value: '',
        expectedLines: defaultContexts,
      },
      {
        name: 'value is True with a capital letter',
        value: 'True',
        expectedLines: defaultContexts,
      },
      {
        name: 'value is TRUE in upper case',
        value: 'TRUE',
        expectedLines: defaultContexts,
      },
      {
        name: 'value is yes',
        value: 'yes',
        expectedLines: defaultContexts,
      },
    ];

    const results = cases.map((testCase) => {
      const run = runScript([repository], {
        outcome: 'success',
        body: variableBody(testCase.value),
      });
      return {
        name: testCase.name,
        status: run.status,
        lines: stdoutLines(run),
      };
    });

    expect(results).toEqual(
      cases.map((testCase) => ({
        name: testCase.name,
        status: testCase.expectedLines.length === 0 ? 3 : 0,
        lines: testCase.expectedLines,
      })),
    );
  });

  test('treats a missing variable (HTTP 404) as no additional contexts and exits 3 when none exist', () => {
    const run = runScript([repository], {
      outcome: 'failure',
      error: notFoundError,
    });

    expect({ status: run.status, lines: stdoutLines(run) }).toEqual({
      status: 3,
      lines: defaultContexts,
    });
  });

  test('prints nothing to stdout, names the repository on stderr and exits non-zero when the API fails for another reason', () => {
    const cases: { name: string; error: string }[] = [
      { name: 'HTTP 500 server error', error: serverError },
      { name: 'HTTP 403 forbidden', error: forbiddenError },
      { name: 'network error', error: networkError },
    ];

    const results = cases.map((testCase) => {
      const run = runScript([repository], {
        outcome: 'failure',
        error: testCase.error,
      });
      return {
        name: testCase.name,
        stdout: run.stdout,
        exitedNonZero: typeof run.status === 'number' && run.status !== 0,
        stderrNamesRepository: run.stderr.includes(repository),
      };
    });

    expect(results).toEqual(
      cases.map((testCase) => ({
        name: testCase.name,
        stdout: '',
        exitedNonZero: true,
        stderrNamesRepository: true,
      })),
    );
  });

  test('exits non-zero with usage output and never calls gh for a missing or malformed argument', () => {
    const invalidArgumentCases: { name: string; args: string[] }[] = [
      { name: 'no argument', args: [] },
      { name: 'empty argument', args: [''] },
      { name: 'owner without repository', args: [owner] },
      { name: 'repository without owner', args: [`/${repositoryName}`] },
      { name: 'trailing slash without repository', args: [`${owner}/`] },
      {
        name: 'extra path segment',
        args: [`${owner}/${repositoryName}/extra`],
      },
      {
        name: 'space instead of slash',
        args: [`${owner} ${repositoryName}`],
      },
    ];

    const results = invalidArgumentCases.map((testCase) => {
      const run = runScript(testCase.args, {
        outcome: 'success',
        body: variableBody('true'),
      });
      return {
        name: testCase.name,
        stdout: run.stdout,
        exitedNonZero: typeof run.status === 'number' && run.status !== 0,
        printsUsage: /usage/i.test(run.stderr),
        ghCalls: run.calls,
      };
    });

    expect(results).toEqual(
      invalidArgumentCases.map((testCase) => ({
        name: testCase.name,
        stdout: '',
        exitedNonZero: true,
        printsUsage: true,
        ghCalls: [],
      })),
    );
  });

  test('requests the Actions variable of the given repository through gh api', () => {
    const run = runScript([repository], {
      outcome: 'success',
      body: variableBody('true'),
    });

    const apiCallArguments = run.calls.map((call) => call.split(' '));
    expect(
      apiCallArguments.filter(
        (callArguments) =>
          callArguments[0] === 'api' &&
          callArguments.includes(variableEndpoint),
      ),
    ).toHaveLength(1);
  });

  test('reads the Actions variable endpoint once, exiting 3 for an empty result with no existing contexts', () => {
    const cases: {
      name: string;
      response: StubResponse;
      expectedLines: string[];
    }[] = [
      {
        name: 'value is false',
        response: { outcome: 'success', body: variableBody('false') },
        expectedLines: defaultContexts,
      },
      {
        name: 'value is true',
        response: { outcome: 'success', body: variableBody('true') },
        expectedLines: repositoryCiContexts,
      },
      {
        name: 'value is pending',
        response: { outcome: 'success', body: variableBody('pending') },
        expectedLines: repositoryCiContexts,
      },
      {
        name: 'variable is missing',
        response: { outcome: 'failure', error: notFoundError },
        expectedLines: defaultContexts,
      },
    ];

    const results = cases.map((testCase) => {
      const run = runScript([repository], testCase.response);
      const variableCalls = run.calls.filter((call) =>
        call.includes(variableEndpoint),
      );
      return {
        name: testCase.name,
        status: run.status,
        lines: stdoutLines(run),
        variableCalls: variableCalls.length,
      };
    });

    expect(results).toEqual(
      cases.map((testCase) => ({
        name: testCase.name,
        status: testCase.expectedLines.length === 0 ? 3 : 0,
        lines: testCase.expectedLines,
        variableCalls: 1,
      })),
    );
  });

  test('keeps existing contexts except umino-job when the variable is false', () => {
    const run = runScript(
      [repository],
      { outcome: 'success', body: variableBody('false') },
      { EXISTING_REQUIRED_CONTEXTS: 'ci\numino-job\ncustom-check' },
    );

    expect({
      status: run.status,
      stdout: run.stdout,
      variableCalls: run.calls.filter((call) => call.includes(variableEndpoint))
        .length,
    }).toEqual({
      status: 0,
      stdout: 'ci\ncustom-check\n',
      variableCalls: 1,
    });
  });

  test('prints no contexts for a missing variable when only umino-job exists', () => {
    const run = runScript(
      [repository],
      { outcome: 'failure', error: notFoundError },
      { EXISTING_REQUIRED_CONTEXTS: 'umino-job' },
    );

    expect({
      status: run.status,
      stdout: run.stdout,
      variableCalls: run.calls.filter((call) => call.includes(variableEndpoint))
        .length,
    }).toEqual({
      status: 0,
      stdout: '',
      variableCalls: 1,
    });
  });

  test('keeps custom contexts for a missing variable', () => {
    const run = runScript(
      [repository],
      { outcome: 'failure', error: notFoundError },
      { EXISTING_REQUIRED_CONTEXTS: 'custom-check\numino-job' },
    );

    expect({ status: run.status, stdout: run.stdout }).toEqual({
      status: 0,
      stdout: 'custom-check\n',
    });
  });

  test('prints ci regardless of existing contexts when the variable is true', () => {
    const run = runScript(
      [repository],
      { outcome: 'success', body: variableBody('true') },
      { EXISTING_REQUIRED_CONTEXTS: 'custom-check' },
    );

    expect({ status: run.status, stdout: run.stdout }).toEqual({
      status: 0,
      stdout: 'ci\n',
    });
  });

  test('exits 4 with a WARNING and no stdout when a read failure occurs while ci is required', () => {
    const run = runScript(
      [repository],
      { outcome: 'failure', error: serverError },
      { EXISTING_REQUIRED_CONTEXTS: 'ci\ncustom-check' },
    );

    expect(run.status).toBe(4);
    expect(run.stdout).toBe('');
    expect(run.stderr).toMatch(/^WARNING:/m);
  });

  test('removes umino-job and exits 0 when a non-404 read failure occurs without ci', () => {
    const run = runScript(
      [repository],
      { outcome: 'failure', error: serverError },
      { EXISTING_REQUIRED_CONTEXTS: 'umino-job\ncustom-check' },
    );

    expect({ status: run.status, stdout: run.stdout }).toEqual({
      status: 0,
      stdout: 'custom-check\n',
    });
  });

  test('exits 3 with a NOTICE whenever the resulting contexts are empty and none existed', () => {
    const cases: { name: string; response: StubResponse }[] = [
      {
        name: 'variable is false',
        response: { outcome: 'success', body: variableBody('false') },
      },
      {
        name: 'variable is another value',
        response: { outcome: 'success', body: variableBody('unexpected') },
      },
      {
        name: 'variable is missing',
        response: { outcome: 'failure', error: notFoundError },
      },
      {
        name: 'variable read fails for a non-404 reason',
        response: { outcome: 'failure', error: serverError },
      },
    ];

    const results = cases.map((testCase) => {
      const run = runScript([repository], testCase.response);
      return {
        name: testCase.name,
        status: run.status,
        stdout: run.stdout,
        hasNotice: /^NOTICE:/m.test(run.stderr),
      };
    });

    expect(results).toEqual(
      cases.map((testCase) => ({
        name: testCase.name,
        status: 3,
        stdout: '',
        hasNotice: true,
      })),
    );
  });

  test('never emits umino-job in stdout on any variable outcome', () => {
    const cases: StubResponse[] = [
      { outcome: 'success', body: variableBody('true') },
      { outcome: 'success', body: variableBody('false') },
      { outcome: 'success', body: variableBody('pending') },
      { outcome: 'failure', error: notFoundError },
      { outcome: 'failure', error: serverError },
    ];

    const outputs = cases.map(
      (response) =>
        runScript([repository], response, {
          EXISTING_REQUIRED_CONTEXTS: 'umino-job\ncustom-check',
        }).stdout,
    );

    expect(outputs.every((stdout) => !stdout.includes('umino-job'))).toBe(true);
  });
});
