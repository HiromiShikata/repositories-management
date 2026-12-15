import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/pull-request-gitleaks.sh',
);

type ScriptResult = {
  status: number | null;
  stderr: string;
  recordedEnvironment: string;
  recordedArguments: string;
};

const runScript = (gitleaksStubBody: string): ScriptResult => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'pull-request-gitleaks-'),
  );
  const stubPath = path.join(directory, 'gitleaks');
  fs.writeFileSync(
    stubPath,
    `#!/bin/bash
env | grep '^GIT_CONFIG_' > "${directory}/environment"
echo "$@" > "${directory}/arguments"
${gitleaksStubBody}
`,
    { mode: 0o755 },
  );
  try {
    const result = spawnSync('bash', [scriptPath], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITLEAKS_BIN: stubPath,
        GITLEAKS_LOG: path.join(directory, 'gitleaks.log'),
        GIT_AUTH_TOKEN: 'stub_token',
        BASE_SHA: 'basesha',
        HEAD_SHA: 'headsha',
      },
    });
    return {
      status: result.status,
      stderr: result.stderr,
      recordedEnvironment: fs.readFileSync(
        path.join(directory, 'environment'),
        'utf8',
      ),
      recordedArguments: fs.readFileSync(
        path.join(directory, 'arguments'),
        'utf8',
      ),
    };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
};

describe('pull-request-gitleaks.sh', () => {
  test('scans the pull request commit range with the token handed to git for fetching file contents', () => {
    const result = runScript('echo "1:00PM INF no leaks found"');

    expect(result.status).toBe(0);
    expect(result.recordedArguments).toContain('--log-opts=basesha..headsha');
    expect(result.recordedArguments).toContain('--config=.gitleaks.toml');
    expect(result.recordedEnvironment).toContain(
      'GIT_CONFIG_KEY_0=http.https://github.com/.extraheader',
    );
    expect(result.recordedEnvironment).toContain(
      `GIT_CONFIG_VALUE_0=AUTHORIZATION: basic ${Buffer.from('x-access-token:stub_token').toString('base64')}`,
    );
  });

  test('fails when gitleaks logs an error even though it exits 0', () => {
    const result = runScript(
      'echo "1:00PM ERR error=\\"stderr is not empty\\""; echo "1:00PM INF no leaks found"',
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('were not fully scanned');
  });

  test('fails with the exit code of gitleaks when it finds a leak', () => {
    const result = runScript('echo "1:00PM WRN leaks found: 1"; exit 7');

    expect(result.status).toBe(7);
  });
});
