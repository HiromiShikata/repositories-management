import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../promote-pending-repository-ci-variable.sh',
);

const repository = 'owner/repo';
const defaultBranch = 'main';
const variableEndpoint =
  `repos/${repository}/actions/variables/` +
  'PULL_REQUEST_CHECKS_IN_REPOSITORY_CI';
const contextsEndpoint = `repos/${repository}/branches/${defaultBranch}/protection/required_status_checks`;

const ghStubSource = `#!/usr/bin/env bash
set -uo pipefail

printf '%s\\n' "$*" >> "$GH_CALL_LOG"

if [ "$1" = "api" ] && [ "$2" = "$GH_VARIABLE_ENDPOINT" ]; then
  if [ -f "$GH_STATE_FILE" ]; then
    printf '%s\\n' "$GH_READ_BACK_VALUE"
    exit 0
  fi
  if [ "$GH_VARIABLE_OUTCOME" = "not-found" ]; then
    printf '%s\\n' 'gh: Not Found (HTTP 404)' >&2
    exit 1
  fi
  if [ "$GH_VARIABLE_OUTCOME" = "error" ]; then
    printf '%s\\n' 'gh: Server Error (HTTP 500)' >&2
    exit 1
  fi
  printf '%s\\n' "$GH_VARIABLE_VALUE"
  exit 0
fi

if [ "$1" = "api" ] && [ "$2" = "$GH_CONTEXTS_ENDPOINT" ]; then
  if [ "$GH_CONTEXTS_OUTCOME" = "error" ]; then
    printf '%s\\n' 'gh: Server Error (HTTP 500)' >&2
    exit 1
  fi
  printf '%s\\n' "$GH_CONTEXTS"
  exit 0
fi

if [ "$1" = "api" ] && [ "$2" = "--method" ] && [ "$3" = "PATCH" ]; then
  if [ "$GH_PATCH_OUTCOME" = "error" ]; then
    printf '%s\\n' 'gh: Server Error (HTTP 500)' >&2
    exit 1
  fi
  : > "$GH_STATE_FILE"
  exit 0
fi

printf '%s\\n' 'gh: unexpected arguments' >&2
exit 1
`;

interface CaseInput {
  variableOutcome: 'success' | 'not-found' | 'error';
  variableValue?: string;
  contextsOutcome: 'success' | 'error';
  contexts: string[];
  patchOutcome: 'success' | 'error';
  readBackValue: string;
}

interface TestCase {
  name: string;
  input: CaseInput;
  expectedExit: number;
  expectedPatchCalled: boolean;
  expectedContextsRead: boolean;
  expectedStderrContainsRepository: boolean;
}

interface ScriptRun {
  status: number | null;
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

const runScript = (input: CaseInput): ScriptRun => {
  const workingDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'promote-pending-repository-ci-variable-'),
  );
  sandboxDirectoriesPendingCleanup.push(workingDirectory);
  const stubDirectory = path.join(workingDirectory, 'bin');
  fs.mkdirSync(stubDirectory);
  fs.writeFileSync(path.join(stubDirectory, 'gh'), ghStubSource, {
    mode: 0o755,
  });
  const callLogPath = path.join(workingDirectory, 'gh-calls.log');
  const stateFilePath = path.join(workingDirectory, 'gh-state');
  fs.writeFileSync(callLogPath, '');

  const result = spawnSync('bash', [scriptPath, repository, defaultBranch], {
    cwd: workingDirectory,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${stubDirectory}:${process.env.PATH ?? ''}`,
      GH_CALL_LOG: callLogPath,
      GH_STATE_FILE: stateFilePath,
      GH_VARIABLE_ENDPOINT: variableEndpoint,
      GH_CONTEXTS_ENDPOINT: contextsEndpoint,
      GH_VARIABLE_OUTCOME: input.variableOutcome,
      GH_VARIABLE_VALUE: input.variableValue ?? '',
      GH_CONTEXTS_OUTCOME: input.contextsOutcome,
      GH_CONTEXTS: input.contexts.join('\n'),
      GH_PATCH_OUTCOME: input.patchOutcome,
      GH_READ_BACK_VALUE: input.readBackValue,
    },
  });

  return {
    status: result.status,
    stderr: result.stderr,
    calls: fs
      .readFileSync(callLogPath, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0),
  };
};

describe('promote-pending-repository-ci-variable.sh', () => {
  test('promotes a pending variable when the required contexts contain ci without umino-job', () => {
    const run = runScript({
      variableOutcome: 'success',
      variableValue: 'pending',
      contextsOutcome: 'success',
      contexts: ['ci'],
      patchOutcome: 'success',
      readBackValue: 'true',
    });
    const calls = run.calls.map((call) => call.split(' '));
    const patchCalls = calls.filter(
      (call) =>
        call[0] === 'api' && call[1] === '--method' && call[2] === 'PATCH',
    );

    expect(run.status).toBe(0);
    expect(patchCalls).toEqual([
      ['api', '--method', 'PATCH', variableEndpoint, '-f', 'value=true'],
    ]);
  });

  test('promotes only pending variables after both required contexts are present', () => {
    const cases: TestCase[] = [
      {
        name: 'pending with both required contexts',
        input: {
          variableOutcome: 'success',
          variableValue: 'pending',
          contextsOutcome: 'success',
          contexts: ['ci', 'umino-job'],
          patchOutcome: 'success',
          readBackValue: 'true',
        },
        expectedExit: 0,
        expectedPatchCalled: true,
        expectedContextsRead: true,
        expectedStderrContainsRepository: false,
      },
      {
        name: 'pending without ci',
        input: {
          variableOutcome: 'success',
          variableValue: 'pending',
          contextsOutcome: 'success',
          contexts: ['umino-job'],
          patchOutcome: 'success',
          readBackValue: 'true',
        },
        expectedExit: 1,
        expectedPatchCalled: false,
        expectedContextsRead: true,
        expectedStderrContainsRepository: true,
      },
      {
        name: 'pending with ci only',
        input: {
          variableOutcome: 'success',
          variableValue: 'pending',
          contextsOutcome: 'success',
          contexts: ['ci'],
          patchOutcome: 'success',
          readBackValue: 'true',
        },
        expectedExit: 0,
        expectedPatchCalled: true,
        expectedContextsRead: true,
        expectedStderrContainsRepository: false,
      },
      {
        name: 'pending with a contexts read error',
        input: {
          variableOutcome: 'success',
          variableValue: 'pending',
          contextsOutcome: 'error',
          contexts: [],
          patchOutcome: 'success',
          readBackValue: 'true',
        },
        expectedExit: 1,
        expectedPatchCalled: false,
        expectedContextsRead: true,
        expectedStderrContainsRepository: false,
      },
      {
        name: 'pending with a patch error',
        input: {
          variableOutcome: 'success',
          variableValue: 'pending',
          contextsOutcome: 'success',
          contexts: ['ci', 'umino-job'],
          patchOutcome: 'error',
          readBackValue: 'true',
        },
        expectedExit: 1,
        expectedPatchCalled: true,
        expectedContextsRead: true,
        expectedStderrContainsRepository: false,
      },
      {
        name: 'pending with a failed read-back',
        input: {
          variableOutcome: 'success',
          variableValue: 'pending',
          contextsOutcome: 'success',
          contexts: ['ci', 'umino-job'],
          patchOutcome: 'success',
          readBackValue: 'pending',
        },
        expectedExit: 1,
        expectedPatchCalled: true,
        expectedContextsRead: true,
        expectedStderrContainsRepository: false,
      },
      {
        name: 'true value',
        input: {
          variableOutcome: 'success',
          variableValue: 'true',
          contextsOutcome: 'success',
          contexts: ['ci', 'umino-job'],
          patchOutcome: 'success',
          readBackValue: 'true',
        },
        expectedExit: 0,
        expectedPatchCalled: false,
        expectedContextsRead: false,
        expectedStderrContainsRepository: false,
      },
      {
        name: 'unset variable',
        input: {
          variableOutcome: 'not-found',
          contextsOutcome: 'success',
          contexts: ['ci', 'umino-job'],
          patchOutcome: 'success',
          readBackValue: 'true',
        },
        expectedExit: 0,
        expectedPatchCalled: false,
        expectedContextsRead: false,
        expectedStderrContainsRepository: false,
      },
      {
        name: 'false value',
        input: {
          variableOutcome: 'success',
          variableValue: 'false',
          contextsOutcome: 'success',
          contexts: ['ci', 'umino-job'],
          patchOutcome: 'success',
          readBackValue: 'true',
        },
        expectedExit: 0,
        expectedPatchCalled: false,
        expectedContextsRead: false,
        expectedStderrContainsRepository: false,
      },
      {
        name: 'variable read error',
        input: {
          variableOutcome: 'error',
          contextsOutcome: 'success',
          contexts: ['ci', 'umino-job'],
          patchOutcome: 'success',
          readBackValue: 'true',
        },
        expectedExit: 1,
        expectedPatchCalled: false,
        expectedContextsRead: false,
        expectedStderrContainsRepository: true,
      },
    ];

    cases.forEach((testCase) => {
      const run = runScript(testCase.input);
      const calls = run.calls.map((call) => call.split(' '));
      const patchCalls = calls.filter(
        (call) =>
          call[0] === 'api' && call[1] === '--method' && call[2] === 'PATCH',
      );
      const contextsCalls = calls.filter(
        (call) => call[0] === 'api' && call[1] === contextsEndpoint,
      );

      expect({
        name: testCase.name,
        status: run.status,
        patchCalled: patchCalls.length === 1,
        contextsRead: contextsCalls.length === 1,
        stderrContainsRepository: run.stderr.includes(repository),
      }).toEqual({
        name: testCase.name,
        status: testCase.expectedExit,
        patchCalled: testCase.expectedPatchCalled,
        contextsRead: testCase.expectedContextsRead,
        stderrContainsRepository: testCase.expectedStderrContainsRepository,
      });

      if (testCase.expectedPatchCalled) {
        expect(patchCalls).toEqual([
          ['api', '--method', 'PATCH', variableEndpoint, '-f', 'value=true'],
        ]);
      }
    });
  });
});
