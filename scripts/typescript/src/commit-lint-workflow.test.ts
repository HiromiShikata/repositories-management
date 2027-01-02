import * as fs from 'fs';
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

describe('"if" condition expressions of the pull request checks do not depend on github.head_ref (https://github.com/HiromiShikata/repositories-management/issues/757)', () => {
  const stepAndHeadRefCases: [string, string][] = [
    [bareIssueNumberShorthandStepName, 'hotfix-branch'],
    [bareIssueNumberShorthandStepName, 'release-candidate-branch'],
    [bareIssueNumberShorthandStepName, 'i757'],
    [installCommitlintStepName, 'hotfix-branch'],
    [installCommitlintStepName, 'release-candidate-branch'],
    [installCommitlintStepName, 'i757'],
    [lintCommitsStepName, 'hotfix-branch'],
    [lintCommitsStepName, 'release-candidate-branch'],
    [lintCommitsStepName, 'i757'],
  ];

  test.each(stepAndHeadRefCases)(
    '%s step evaluates its if: condition to true (not skipped) when github.head_ref is %s',
    (stepName, headRef) => {
      const expression = extractIfConditionExpression(stepName);
      expect(
        evaluateGitHubActionsIfExpression(expression, {
          github: { head_ref: headRef },
        }),
      ).toBe(true);
    },
  );
});

describe('"Check PR title follows conventional commit format" step is never skipped based on github.head_ref (https://github.com/HiromiShikata/repositories-management/issues/757)', () => {
  test.each(['i757', 'release-candidate', 'main-sync'])(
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

describe('Checkout code step credentials (declared setting)', () => {
  test('does not persist the write-capable token in .git/config', () => {
    expect(extractStep('Checkout code').with).toEqual(
      expect.objectContaining({ 'persist-credentials': false }),
    );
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
