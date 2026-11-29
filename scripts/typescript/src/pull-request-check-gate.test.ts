import { spawnSync } from 'child_process';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/pull-request-check-gate.sh',
);

const checkIds = [
  'commit-lint-checkout',
  'bare-issue',
  'commit-lint-title',
  'commit-lint-run',
  'gitleaks-download',
  'gitleaks-run',
  'linked-issues-checkout',
  'linked-issues',
  'dont-merge',
] as const;

const outcomeEnvironmentName = (checkId: string): string =>
  `${checkId.replace(/-/g, '_').toUpperCase()}_OUTCOME`;

const runGateScript = (
  outcomes: Record<string, string | undefined>,
): { status: number | null; stdout: string; stderr: string } => {
  const environment = { ...process.env };
  for (const checkId of checkIds) {
    const variableName = outcomeEnvironmentName(checkId);
    delete environment[variableName];
    const outcome = outcomes[checkId];
    if (outcome !== undefined) environment[variableName] = outcome;
  }
  const result = spawnSync('bash', [scriptPath], {
    encoding: 'utf8',
    env: environment,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
};

describe('pull-request-check-gate.sh', () => {
  test.each([
    {
      name: 'passes when all outcomes are success or skipped',
      outcomes: Object.fromEntries(
        checkIds.map((checkId, index) => [
          checkId,
          index === checkIds.length - 1 ? 'skipped' : 'success',
        ]),
      ),
      expectedStatus: 0,
      expectedOutput: '',
    },
    ...checkIds.map((checkId) => ({
      name: `fails when ${checkId} fails`,
      outcomes: Object.fromEntries(
        checkIds.map((candidate) => [
          candidate,
          candidate === checkId ? 'failure' : 'success',
        ]),
      ),
      expectedStatus: 1,
      expectedOutput: `Pull request check failed: ${checkId}`,
    })),
    {
      name: 'fails when an outcome is cancelled',
      outcomes: Object.fromEntries(checkIds.map((checkId) => [checkId, 'cancelled'])),
      expectedStatus: 1,
      expectedOutput: 'Pull request check failed: commit-lint-checkout',
    },
    {
      name: 'fails when an outcome is unset',
      outcomes: Object.fromEntries(
        checkIds.map((checkId, index) => [
          checkId,
          index === 0 ? undefined : 'success',
        ]),
      ),
      expectedStatus: 1,
      expectedOutput: 'Pull request check failed: commit-lint-checkout',
    },
    {
      name: 'fails when dont-merge outcome is unset',
      outcomes: Object.fromEntries(
        checkIds.map((checkId) => [
          checkId,
          checkId === 'dont-merge' ? undefined : 'success',
        ]),
      ),
      expectedStatus: 1,
      expectedOutput: 'Pull request check failed: dont-merge',
    },
  ])('$name', ({ outcomes, expectedStatus, expectedOutput }) => {
    const result = runGateScript(outcomes);
    expect(result.status).toBe(expectedStatus);
    if (expectedStatus === 0) {
      expect(result.stdout).toBe('');
    } else {
      expect(result.stdout).toContain(expectedOutput);
    }
  });
});
