import { spawnSync, type SpawnSyncReturns } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as yaml from 'js-yaml';

const workflowPath = path.join(
  __dirname,
  '../../../.github/workflows/umino-project.yml',
);
const workflowContent = fs.readFileSync(workflowPath, 'utf8');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parsedWorkflow: Record<string, unknown> = (() => {
  const workflow: unknown = yaml.load(workflowContent);
  if (!isRecord(workflow)) throw new Error('workflow is not a map');
  return workflow;
})();

const extractStep = (stepName: string): Record<string, unknown> => {
  const jobs = parsedWorkflow.jobs;
  if (!isRecord(jobs) || !isRecord(jobs['umino-job'])) {
    throw new Error('umino-job was not found');
  }
  const stepsValue = jobs['umino-job'].steps;
  if (!Array.isArray(stepsValue)) throw new Error('umino-job steps were not found');
  const steps: unknown[] = stepsValue;
  const step = steps.find(
    (candidate) => isRecord(candidate) && candidate.name === stepName,
  );
  if (!isRecord(step)) throw new Error(`workflow step ${stepName} was not found`);
  return step;
};

const extractRunScript = (stepName: string): string => {
  const run = extractStep(stepName).run;
  if (typeof run !== 'string') throw new Error(`step ${stepName} has no run script`);
  return run;
};

const lintCommitsStepName = 'Lint commits';
const bareIssueNumberShorthandStepName =
  'Check for bare issue-number shorthand';
const installCommitlintStepName = 'Install commitlint';
const prTitleConventionalCommitStepName =
  'Check PR title follows conventional commit format';

const extractIfConditionExpression = (stepName: string): string => {
  const condition = extractStep(stepName).if;
  if (typeof condition !== 'string') {
    throw new Error(`no if: expression found for: ${stepName}`);
  }
  return condition;
};

type GitHubActionsExpressionContext = { github: { head_ref: string } };

const evaluateGitHubActionsIfExpression = (
  expression: string,
  context: GitHubActionsExpressionContext,
): boolean => {
  const resolveOperand = (token: string): string => {
    const trimmed = token.trim();
    if (trimmed === 'github.event_name') return 'pull_request';
    if (trimmed === 'vars.PULL_REQUEST_CHECKS_IN_REPOSITORY_CI') return 'false';
    const quotedStringMatch = trimmed.match(/^'([^']*)'$/);
    if (quotedStringMatch !== null) return quotedStringMatch[1];
    if (trimmed === 'github.head_ref') return context.github.head_ref;
    throw new Error(`unsupported operand: ${trimmed}`);
  };
  return expression.split('&&').map((comparison) => {
    const notEqualMatch = comparison.trim().match(/^(.+?)!=(.+)$/);
    if (notEqualMatch !== null) return resolveOperand(notEqualMatch[1]) !== resolveOperand(notEqualMatch[2]);
    const equalMatch = comparison.trim().match(/^(.+?)==(.+)$/);
    if (equalMatch !== null) return resolveOperand(equalMatch[1]) === resolveOperand(equalMatch[2]);
    throw new Error(`unsupported comparison: ${comparison}`);
  }).every(Boolean);
};

const stepRunsForContext = (stepName: string, context: GitHubActionsExpressionContext): boolean => {
  const condition = extractStep(stepName).if;
  if (typeof condition !== 'string') return true;
  return evaluateGitHubActionsIfExpression(condition.replace(/github\.event_name/g, "'pull_request'").replace(/vars\.PULL_REQUEST_CHECKS_IN_REPOSITORY_CI/g, "'false'"), context);
};

describe('"if" condition expressions gating fleet-live steps on github.head_ref (https://github.com/HiromiShikata/repositories-management/issues/757)', () => {
  const fleetLiveGatedStepNames = [
    bareIssueNumberShorthandStepName,
    installCommitlintStepName,
    lintCommitsStepName,
  ];

  test.each(fleetLiveGatedStepNames)(
    '%s step evaluates its if: condition to false (skipped) when github.head_ref is fleet-live',
    (stepName) => {
      const expression = extractIfConditionExpression(stepName);
      expect(
        evaluateGitHubActionsIfExpression(expression, {
          github: { head_ref: 'fleet-live' },
        }),
      ).toBe(false);
    },
  );

  test.each(fleetLiveGatedStepNames)(
    '%s step evaluates its if: condition to false (skipped) when github.head_ref is fleet-live-to-main',
    (stepName) => {
      const expression = extractIfConditionExpression(stepName);
      expect(
        evaluateGitHubActionsIfExpression(expression, {
          github: { head_ref: 'fleet-live-to-main' },
        }),
      ).toBe(false);
    },
  );

  test.each(fleetLiveGatedStepNames)(
    '%s step evaluates its if: condition to true (not skipped) when github.head_ref is an ordinary feature branch',
    (stepName) => {
      const expression = extractIfConditionExpression(stepName);
      expect(
        evaluateGitHubActionsIfExpression(expression, {
          github: { head_ref: 'i757' },
        }),
      ).toBe(true);
    },
  );
});

describe('"Check PR title follows conventional commit format" step is never skipped based on github.head_ref (https://github.com/HiromiShikata/repositories-management/issues/757)', () => {
  test.each(['fleet-live', 'fleet-live-to-main', 'i757'])(
    'runs unconditionally (if: absent defaults to always-run) when github.head_ref is %s',
    (headRef) => {
      expect(
        stepRunsForContext(prTitleConventionalCommitStepName, {
          github: { head_ref: headRef },
        }),
      ).toBe(true);
    },
  );
});

const resolveCommitlintCacheKeyStepName = 'Resolve commitlint cache key';
const installCommitlintRunDirectoryPath = '/tmp/commitlint-run';

type FakeNpmSandbox = {
  sandboxDir: string;
  binDir: string;
  npmLogPath: string;
  githubOutputPath: string;
};

const createFakeNpmSandbox = (npmBody: string): FakeNpmSandbox => {
  const sandboxDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'commit-lint-workflow-npm-'),
  );
  const binDir = path.join(sandboxDir, 'bin');
  fs.mkdirSync(binDir);
  const npmLogPath = path.join(sandboxDir, 'npm-invocations.log');
  fs.writeFileSync(
    path.join(binDir, 'npm'),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "$STUB_NPM_LOG"\n${npmBody}\n`,
    { mode: 0o755 },
  );
  const githubOutputPath = path.join(sandboxDir, 'github-output');
  fs.writeFileSync(githubOutputPath, '');
  return { sandboxDir, binDir, npmLogPath, githubOutputPath };
};

const runWorkflowStepScript = (
  script: string,
  sandbox: FakeNpmSandbox,
): SpawnSyncReturns<string> =>
  spawnSync('bash', ['-c', `set -e\n${script}`], {
    cwd: sandbox.sandboxDir,
    encoding: 'utf8',
    env: {
      PATH: `${sandbox.binDir}:${process.env.PATH ?? ''}`,
      STUB_NPM_LOG: sandbox.npmLogPath,
      GITHUB_OUTPUT: sandbox.githubOutputPath,
      CLI_VERSION: '21.2.4',
      CONFIG_VERSION: '21.1.0',
    },
  });

describe('Resolve commitlint cache key step', () => {
  test('writes the latest @commitlint/cli and @commitlint/config-conventional versions as the cache key', () => {
    const sandbox = createFakeNpmSandbox(
      [
        'case "$*" in',
        '  "view @commitlint/cli version") echo 21.2.4 ;;',
        '  "view @commitlint/config-conventional version") echo 21.1.0 ;;',
        '  *) echo "unexpected npm $*" >&2; exit 2 ;;',
        'esac',
      ].join('\n'),
    );
    try {
      const outcome = runWorkflowStepScript(
        extractRunScript(resolveCommitlintCacheKeyStepName),
        sandbox,
      );
      expect(outcome.status).toBe(0);
      expect(fs.readFileSync(sandbox.githubOutputPath, 'utf8')).toBe(
        [
          'cli-version=21.2.4',
          'config-version=21.1.0',
          'key=21.2.4-21.1.0',
          '',
        ].join('\n'),
      );
    } finally {
      fs.rmSync(sandbox.sandboxDir, { recursive: true, force: true });
    }
  });

  test('fails the step and writes no cache key when npm cannot resolve a version', () => {
    const sandbox = createFakeNpmSandbox(
      'echo "registry unreachable" >&2\nexit 1',
    );
    try {
      const outcome = runWorkflowStepScript(
        extractRunScript(resolveCommitlintCacheKeyStepName),
        sandbox,
      );
      expect(outcome.status).not.toBe(0);
      expect(fs.readFileSync(sandbox.githubOutputPath, 'utf8')).toBe('');
    } finally {
      fs.rmSync(sandbox.sandboxDir, { recursive: true, force: true });
    }
  });
});

describe('Checkout code step credentials (declared setting)', () => {
  test('does not persist the write-capable token in .git/config', () => {
    expect(extractStep('Checkout code').with).toEqual(
      expect.objectContaining({ 'persist-credentials': false }),
    );
  });
});

describe('Install commitlint step with the restored cache', () => {
  const runInstallStepIn = (
    commitlintRunDirectory: string,
    sandbox: FakeNpmSandbox,
  ): SpawnSyncReturns<string> => {
    const script = extractRunScript(installCommitlintStepName)
      .split(installCommitlintRunDirectoryPath)
      .join(commitlintRunDirectory);
    return runWorkflowStepScript(script, sandbox);
  };

  test('skips npm when the restored cache already contains the commitlint binary', () => {
    const sandbox = createFakeNpmSandbox('exit 0');
    try {
      const commitlintRunDirectory = path.join(
        sandbox.sandboxDir,
        'commitlint-run',
      );
      const binaryPath = path.join(
        commitlintRunDirectory,
        'node_modules/.bin/commitlint',
      );
      fs.mkdirSync(path.dirname(binaryPath), { recursive: true });
      fs.writeFileSync(binaryPath, '#!/usr/bin/env bash\nexit 0\n', {
        mode: 0o755,
      });

      const outcome = runInstallStepIn(commitlintRunDirectory, sandbox);

      expect(outcome.status).toBe(0);
      expect(outcome.stdout).toContain('commitlint restored from cache');
      expect(fs.existsSync(sandbox.npmLogPath)).toBe(false);
    } finally {
      fs.rmSync(sandbox.sandboxDir, { recursive: true, force: true });
    }
  });

  test('installs @commitlint/cli and @commitlint/config-conventional with npm when the restored cache lacks the binary', () => {
    const sandbox = createFakeNpmSandbox('exit 0');
    try {
      const commitlintRunDirectory = path.join(
        sandbox.sandboxDir,
        'commitlint-run',
      );

      const outcome = runInstallStepIn(commitlintRunDirectory, sandbox);

      expect(outcome.status).toBe(0);
      expect(fs.readFileSync(sandbox.npmLogPath, 'utf8')).toBe(
        [
          'init -y',
          'install --no-fund --ignore-scripts --save-dev @commitlint/cli@21.2.4 @commitlint/config-conventional@21.1.0',
          '',
        ].join('\n'),
      );
    } finally {
      fs.rmSync(sandbox.sandboxDir, { recursive: true, force: true });
    }
  });
});

const extractPullRequestEventTypes = (content: string): string[] => {
  const workflow = yaml.load(content);
  if (!isRecord(workflow) || !isRecord(workflow.on)) throw new Error('workflow triggers were not found');
  const pullRequest = workflow.on.pull_request;
  if (!isRecord(pullRequest) || !Array.isArray(pullRequest.types)) throw new Error('pull_request types were not found');
  return pullRequest.types.filter((type): type is string => typeof type === 'string');
};

type SimulatedPullRequestRun = {
  action: string;
  pullRequestChecksInRepositoryCi: string | undefined;
};

const doesJobRunForSimulatedPullRequest = (
  jobIfExpression: string | null,
  run: SimulatedPullRequestRun,
): boolean => {
  if (jobIfExpression === null) {
    return true;
  }
  const substitutedExpression = jobIfExpression
    .replace(/github\.event_name/g, JSON.stringify('pull_request'))
    .replace(/github\.event\.action/g, JSON.stringify(run.action))
    .replace(
      /vars\.PULL_REQUEST_CHECKS_IN_REPOSITORY_CI/g,
      JSON.stringify(run.pullRequestChecksInRepositoryCi ?? ''),
    );
  const evaluated: unknown = eval(substitutedExpression);
  if (typeof evaluated !== 'boolean') {
    throw new Error(
      `Expected a boolean result for expression "${substitutedExpression}", got: ${String(evaluated)}`,
    );
  }
  return evaluated;
};

describe('commit-lint step condition with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI', () => {
  const commitLintJobIfExpression = String(extractStep('Check PR title follows conventional commit format').if);

  const repositoryVariableCases = extractPullRequestEventTypes(
    workflowContent,
  ).flatMap((action) => [
    {
      name: `pull_request ${action} with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI unset`,
      action,
      pullRequestChecksInRepositoryCi: undefined,
      expectedRun: true,
    },
    {
      name: `pull_request ${action} with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI false`,
      action,
      pullRequestChecksInRepositoryCi: 'false',
      expectedRun: true,
    },
    {
      name: `pull_request ${action} with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI true`,
      action,
      pullRequestChecksInRepositoryCi: 'true',
      expectedRun: false,
    },
  ]);

  test.each(repositoryVariableCases)(
    '$name evaluates the job condition to $expectedRun',
    ({ action, pullRequestChecksInRepositoryCi, expectedRun }) => {
      const runsJob = doesJobRunForSimulatedPullRequest(
        commitLintJobIfExpression,
        { action, pullRequestChecksInRepositoryCi },
      );

      expect(runsJob).toBe(expectedRun);
    },
  );
});
