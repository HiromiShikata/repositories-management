import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/workflow-check-runs-state.sh',
);

test('evaluates check runs from every gh api page', () => {
  const directory = mkdtempSync(
    path.join(tmpdir(), 'workflow-check-runs-state-'),
  );
  const ghPath = path.join(directory, 'gh');
  mkdirSync(path.join(directory, 'state'));
  writeFileSync(
    ghPath,
    `#!/usr/bin/env bash
set -e
count=$(cat "$STATE_DIR/count" 2>/dev/null || echo 0)
count=$((count + 1)); printf '%s' "$count" > "$STATE_DIR/count"
if [ "$count" = 1 ]; then printf '%s\\n' '{"check_runs":[{"name":"build","status":"completed","conclusion":"success","completed_at":"2026-01-01T00:00:00Z"}]}'
else printf '%s\\n' '{"check_runs":[{"name":"security","status":"completed","conclusion":"failure","completed_at":"2026-01-02T00:00:00Z"}]}'
fi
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
          STATE_DIR: path.join(directory, 'state'),
        },
      },
    );
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('failing');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
