import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../branch-protection-required-checks-json.sh',
);

const repository = 'HiromiShikata/managed-repo';
const defaultBranch = 'main';
const ghStubSource = `#!/usr/bin/env bash
set -uo pipefail

printf '%s\\n' "$*" >> "$GH_CALL_LOG"

if [ "$GH_STUB_OUTCOME" = "failure" ]; then
  printf '%s\\n' 'gh: Server Error (HTTP 500)' >&2
  exit 1
fi

case "$*" in
  *"branches/$GH_DEFAULT_BRANCH"*) printf '%s\\n' 'branch-sha' ;;
  *'pulls?state=all'*) ;;
  *'check-runs?per_page=100'*)
    if [ "$GH_STUB_OUTCOME" = "app-unresolved" ]; then
      printf 'ci\\t\\n'
    else
      printf 'ci\\t123\\n'
    fi
    ;;
  *) ;;
esac
`;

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

const runScript = (
  contexts: string | undefined,
  outcome: 'success' | 'failure' | 'app-unresolved' = 'success',
): ScriptRun => {
  const workingDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'branch-protection-required-checks-json-'),
  );
  sandboxDirectoriesPendingCleanup.push(workingDirectory);
  const stubDirectory = path.join(workingDirectory, 'bin');
  fs.mkdirSync(stubDirectory);
  fs.writeFileSync(path.join(stubDirectory, 'gh'), ghStubSource, {
    mode: 0o755,
  });
  const callLogPath = path.join(workingDirectory, 'gh-calls.log');
  fs.writeFileSync(callLogPath, '');
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${stubDirectory}:${process.env.PATH ?? ''}`,
    GH_CALL_LOG: callLogPath,
    GH_DEFAULT_BRANCH: defaultBranch,
    GH_STUB_OUTCOME: outcome,
  };
  if (contexts === undefined) {
    delete environment.REQUIRED_CONTEXT_LINES;
  } else {
    environment.REQUIRED_CONTEXT_LINES = contexts;
  }

  const result = spawnSync('bash', [scriptPath, repository, defaultBranch], {
    cwd: workingDirectory,
    encoding: 'utf8',
    env: environment,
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

describe('branch-protection-required-checks-json.sh', () => {
  test.each([
    ['an empty value', ''],
    ['an unset value', undefined],
  ])('%s prints an empty JSON array without calling gh', (_name, contexts) => {
    const run = runScript(contexts);

    expect({
      status: run.status,
      stdout: run.stdout,
      calls: run.calls,
    }).toEqual({
      status: 0,
      stdout: '[]\n',
      calls: [],
    });
  });

  test('passes each required context to the checks script and preserves its JSON output', () => {
    const run = runScript('ci');

    expect({ status: run.status, stdout: run.stdout }).toEqual({
      status: 0,
      stdout: '[{"context":"ci","app_id":123}]\n',
    });
    expect(run.calls).toEqual([
      `api repos/${repository}/branches/${defaultBranch} --jq .commit.sha`,
      `api repos/${repository}/pulls?state=all&sort=updated&direction=desc&per_page=10 --jq .[].head.sha`,
      `api repos/${repository}/commits/branch-sha/check-runs?per_page=100 --jq .check_runs[] | [.name, (.app.id // "")] | @tsv`,
    ]);
  });

  test('returns exit 3 and the not-protecting warning without stdout when app resolution exits 3', () => {
    const run = runScript('ci', 'app-unresolved');

    expect({ status: run.status, stdout: run.stdout }).toEqual({
      status: 3,
      stdout: '',
    });
    expect(run.stderr).toMatch(
      /^WARNING: not protecting HiromiShikata\/managed-repo because the app of a required status check it must report could not be established.*permanently unmergeable\n$/,
    );
  });

  test('returns exit 1 and the could-not-resolve warning without stdout when app resolution fails otherwise', () => {
    const run = runScript('ci', 'failure');

    expect({ status: run.status, stdout: run.stdout }).toEqual({
      status: 1,
      stdout: '',
    });
    expect(run.stderr).toBe(
      `WARNING: could not resolve the app of a required status check for ${repository}; continuing with the remaining repositories\n`,
    );
  });
});
