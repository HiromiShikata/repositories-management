import { spawnSync } from 'child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/pull-request-title-recheck.sh',
);

const runRecheck = (mode: 'no-run' | 'moved-head' | 'same-head') => {
  const sandbox = mkdtempSync(
    path.join(tmpdir(), 'pull-request-title-recheck-'),
  );
  const binDirectory = path.join(sandbox, 'bin');
  const logPath = path.join(sandbox, 'gh.log');
  mkdirSync(binDirectory);
  writeFileSync(
    path.join(binDirectory, 'gh'),
    `#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_GH_LOG"
case "$1" in
  run)
    if [[ "$STUB_MODE" == no-run ]]; then printf '%s' '[]'; else printf '%s' '[{"databaseId":123,"status":"completed"}]'; fi
    ;;
  api)
    if [[ "$STUB_MODE" == moved-head ]]; then printf '%s' 'new-head'; else printf '%s' 'head-sha'; fi
    ;;
esac
`,
    { mode: 0o755 },
  );
  try {
    const result = spawnSync('bash', [scriptPath], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDirectory}:${process.env.PATH ?? ''}`,
        GH_TOKEN: 'stub-token',
        HEAD_SHA: 'head-sha',
        PR_NUMBER: '42',
        REPOSITORY: 'HiromiShikata/example',
        STUB_GH_LOG: logPath,
        STUB_MODE: mode,
      },
    });
    const calls = readFileSync(logPath, 'utf8');
    return { result, calls };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
};

describe('pull-request-title-recheck.sh', () => {
  test('does not rerun when no matching run is found', () => {
    const { result, calls } = runRecheck('no-run');
    expect(result.status).toBe(0);
    expect(calls).not.toContain('run rerun');
  });

  test('does not rerun when the pull request head moved', () => {
    const { result, calls } = runRecheck('moved-head');
    expect(result.status).toBe(0);
    expect(calls).not.toContain('run rerun');
  });

  test('reruns the completed matching run when the head is unchanged', () => {
    const { result, calls } = runRecheck('same-head');
    expect(result.status).toBe(0);
    expect(calls).toContain('run rerun 123 -R HiromiShikata/example');
  });

  test('passes the repository to the matching run lookup', () => {
    const { calls } = runRecheck('same-head');
    const runListCall = calls
      .split('\n')
      .find((call) => call.startsWith('run list'));
    expect(runListCall).toContain('run list --workflow umino-project.yml');
    expect(runListCall).toContain('-R HiromiShikata/example');
  });
});
