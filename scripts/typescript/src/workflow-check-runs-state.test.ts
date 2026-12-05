import { spawnSync } from 'child_process';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
} from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/workflow-check-runs-state.sh',
);

test.each([
  {
    name: 'a failure on a later page is failing',
    pages: [
      '{"total_count":2,"check_runs":[{"name":"build","status":"completed","conclusion":"success","completed_at":"2026-01-01T00:00:00Z"}]}',
      '{"total_count":2,"check_runs":[{"name":"security","status":"completed","conclusion":"failure","completed_at":"2026-01-02T00:00:00Z"}]}',
    ],
    expectedState: 'failing',
  },
  {
    name: 'all pages succeeding are passing',
    pages: [
      '{"total_count":2,"check_runs":[{"name":"build","status":"completed","conclusion":"success","completed_at":"2026-01-01T00:00:00Z"}]}',
      '{"total_count":2,"check_runs":[{"name":"security","status":"completed","conclusion":"success","completed_at":"2026-01-02T00:00:00Z"}]}',
    ],
    expectedState: 'passing',
  },
  {
    name: 'an in-progress run on page two is pending',
    pages: [
      '{"total_count":2,"check_runs":[{"name":"build","status":"completed","conclusion":"success","completed_at":"2026-01-01T00:00:00Z"}]}',
      '{"total_count":2,"check_runs":[{"name":"security","status":"in_progress","conclusion":null,"started_at":"2026-01-02T00:00:00Z"}]}',
    ],
    expectedState: 'pending',
  },
  {
    name: 'zero runs are nochecks',
    pages: ['{"total_count":0,"check_runs":[]}'],
    expectedState: 'nochecks',
  },
  {
    name: 'a successful rerun supersedes an older failure',
    pages: [
      '{"total_count":2,"check_runs":[{"name":"build","status":"completed","conclusion":"failure","completed_at":"2026-01-01T00:00:00Z"}]}',
      '{"total_count":2,"check_runs":[{"name":"build","status":"completed","conclusion":"success","completed_at":"2026-01-02T00:00:00Z"}]}',
    ],
    expectedState: 'passing',
  },
  {
    name: 'skipped and neutral conclusions are passing',
    pages: [
      '{"total_count":2,"check_runs":[{"name":"build","status":"completed","conclusion":"skipped","completed_at":"2026-01-01T00:00:00Z"}]}',
      '{"total_count":2,"check_runs":[{"name":"security","status":"completed","conclusion":"neutral","completed_at":"2026-01-02T00:00:00Z"}]}',
    ],
    expectedState: 'passing',
  },
])('%s', ({ pages, expectedState }) => {
  const directory = mkdtempSync(
    path.join(tmpdir(), 'workflow-check-runs-state-'),
  );
  const ghPath = path.join(directory, 'gh');
  const stateDirectory = path.join(directory, 'state');
  const pagesPath = path.join(directory, 'pages');
  mkdirSync(stateDirectory);
  writeFileSync(pagesPath, `${pages.join('\n')}\n`);
  writeFileSync(
    ghPath,
    `#!/usr/bin/env bash
set -e
count=$(cat "$STATE_DIR/count" 2>/dev/null || echo 0)
count=$((count + 1)); printf '%s' "$count" > "$STATE_DIR/count"
printf '%s\n' "$@" > "$STATE_DIR/args"
cat "$PAGES_FILE"
`,
    { mode: 0o755 },
  );
  try {
    const result = spawnSync(
      'bash',
      [scriptPath, 'owner/repository', 'head-sha'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${directory}:${process.env.PATH ?? ''}`,
          PAGES_FILE: pagesPath,
          STATE_DIR: stateDirectory,
        },
      },
    );
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(expectedState);
    expect(readFileSync(path.join(stateDirectory, 'count'), 'utf8')).toBe('1');
    const argumentsPassed = readFileSync(
      path.join(stateDirectory, 'args'),
      'utf8',
    )
      .trim()
      .split('\n');
    expect(argumentsPassed).toContain('--paginate');
    expect(argumentsPassed).toContain(
      'repos/owner/repository/commits/head-sha/check-runs?per_page=100',
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
