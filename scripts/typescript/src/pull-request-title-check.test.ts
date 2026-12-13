import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/pull-request-title-check.sh',
);

const runTitleCheck = (title: string) => {
  const sandbox = mkdtempSync(path.join(tmpdir(), 'pull-request-title-check-'));
  const binDirectory = path.join(sandbox, 'bin');
  mkdirSync(binDirectory);
  writeFileSync(
    path.join(binDirectory, 'gh'),
    `#!/usr/bin/env bash
printf '%s' "$STUB_PULL_REQUEST_TITLE"
`,
    { mode: 0o755 },
  );
  try {
    return spawnSync('bash', [scriptPath], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDirectory}:${process.env.PATH ?? ''}`,
        REPOSITORY: 'HiromiShikata/example',
        PR_NUMBER: '42',
        GH_TOKEN: 'stub-token',
        STUB_PULL_REQUEST_TITLE: title,
      },
    });
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
};

describe('pull-request-title-check.sh', () => {
  test.each([
    ['feat: x', 0],
    ['fix(scope)!: x', 0],
    ['foo: x', 1],
    ['feat: Add', 1],
    ['feat:x', 1],
    ['feat: ', 1],
  ])(
    'validates the live title %s with exit code %s',
    (title, expectedExitCode) => {
      const result = runTitleCheck(title);
      expect(result.status).toBe(expectedExitCode);
      if (expectedExitCode === 1) {
        expect(`${result.stdout}${result.stderr}`).toContain(title);
      }
    },
  );
});
