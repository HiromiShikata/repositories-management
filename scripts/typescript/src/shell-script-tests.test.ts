import { execFileSync } from 'child_process';
import * as path from 'path';

const repositoryRoot = path.join(__dirname, '../../..');

describe('repository shell tests', () => {
  test.each([
    'scripts/branch-protection-payload.test.sh',
    'scripts/branch-protection-required-checks.test.sh',
    'scripts/workflow-distribution-gate.test.sh',
  ])('%s exits successfully', (scriptPath) => {
    expect(() =>
      execFileSync('bash', [scriptPath], {
        cwd: repositoryRoot,
        stdio: 'pipe',
      }),
    ).not.toThrow();
  });
});
