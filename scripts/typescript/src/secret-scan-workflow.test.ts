import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

const workflowContent = fs.readFileSync(
  path.join(__dirname, '../../../.github/workflows/umino-project.yml'),
  'utf8',
);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const workflow: unknown = yaml.load(workflowContent);
const extractStepIf = (stepName: string): string => {
  if (!isRecord(workflow) || !isRecord(workflow.jobs) || !isRecord(workflow.jobs['umino-job'])) {
    throw new Error('umino-job was not found');
  }
  const stepsValue = workflow.jobs['umino-job'].steps;
  if (!Array.isArray(stepsValue)) throw new Error('umino-job steps were not found');
  const steps: unknown[] = stepsValue;
  const step = steps.find((candidate) => isRecord(candidate) && candidate.name === stepName);
  if (!isRecord(step) || typeof step.if !== 'string') throw new Error(`step ${stepName} condition was not found`);
  return step.if;
};

type SimulatedPullRequestRun = { action: string; pullRequestChecksInRepositoryCi: string | undefined };
const doesStepRun = (condition: string, run: SimulatedPullRequestRun): boolean => {
  const expression = condition
    .replace(/github\.event_name/g, JSON.stringify('pull_request'))
    .replace(/github\.event\.action/g, JSON.stringify(run.action))
    .replace(/vars\.PULL_REQUEST_CHECKS_IN_REPOSITORY_CI/g, JSON.stringify(run.pullRequestChecksInRepositoryCi ?? ''));
  const result: unknown = eval(expression);
  if (typeof result !== 'boolean') throw new Error(`expected boolean for ${expression}`);
  return result;
};

describe('gitleaks steps with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI', () => {
  const stepNames = ['Download and verify gitleaks binary', 'Run gitleaks on PR commits'];
  const actions = ['opened', 'reopened', 'edited', 'synchronize'];
  test.each(stepNames.flatMap((stepName) => actions.flatMap((action) => [undefined, 'false'].map((value) => ({ stepName, action, value })))))(
    '$stepName runs on pull_request $action when repository CI variable is $value',
    ({ stepName, action, value }) => {
      expect(doesStepRun(extractStepIf(stepName), { action, pullRequestChecksInRepositoryCi: value })).toBe(true);
    },
  );
  test.each(stepNames)('%s skips when repository CI variable is true', (stepName) => {
    expect(doesStepRun(extractStepIf(stepName), { action: 'edited', pullRequestChecksInRepositoryCi: 'true' })).toBe(false);
  });
});
