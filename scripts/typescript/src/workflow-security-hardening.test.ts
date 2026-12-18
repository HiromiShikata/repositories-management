import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

type WorkflowStep = Record<string, unknown>;
type WorkflowJob = Record<string, unknown>;
type Workflow = Record<string, unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const repositoryRoot = path.join(__dirname, '../../..');

const readWorkflow = (relativePath: string): Workflow => {
  const parsed: unknown = yaml.load(
    fs.readFileSync(path.join(repositoryRoot, relativePath), 'utf8'),
  );
  if (!isRecord(parsed)) {
    throw new Error(`expected ${relativePath} to parse as a workflow map`);
  }
  return parsed;
};

const asJobs = (
  workflow: Workflow,
  relativePath: string,
): Record<string, WorkflowJob> => {
  const jobs = workflow.jobs;
  if (!isRecord(jobs)) {
    throw new Error(`expected ${relativePath} to declare jobs`);
  }
  return Object.fromEntries(
    Object.entries(jobs).map(([jobName, job]) => {
      if (!isRecord(job)) {
        throw new Error(`expected ${relativePath} job ${jobName} to be a map`);
      }
      return [jobName, job];
    }),
  );
};

const asSteps = (job: WorkflowJob, jobName: string): WorkflowStep[] => {
  if (!Array.isArray(job.steps)) {
    throw new Error(`expected ${jobName} to declare steps`);
  }
  if (!job.steps.every(isRecord)) {
    throw new Error(`expected ${jobName} steps to be maps`);
  }
  return job.steps;
};

const checkoutAtBaseRevision = (
  steps: WorkflowStep[],
  context: string,
): string => {
  const checkout = steps.find((step) => {
    const uses = step.uses;
    return (
      typeof uses === 'string' &&
      uses.startsWith('actions/checkout@') &&
      typeof step.with === 'object' &&
      step.with !== null &&
      !Array.isArray(step.with) &&
      isRecord(step.with) &&
      step.with.ref === '${{ github.event.pull_request.base.sha }}'
    );
  });
  if (checkout === undefined) {
    throw new Error(`${context} has no checkout of github.event.pull_request.base.sha`);
  }
  if (!isRecord(checkout.with)) {
    throw new Error(`${context} checkout options are not a map`);
  }
  const options = checkout.with;
  expect(typeof options.path).toBe('string');
  expect(options.path).not.toBe('');
  expect(options['persist-credentials']).toBe(false);
  if (typeof options.path !== 'string') {
    throw new Error(`${context} checkout path is not a string`);
  }
  return options.path;
};

const assertRunsFromBaseRevision = (
  steps: WorkflowStep[],
  scriptNames: string[],
  context: string,
): void => {
  const baseCheckoutPath = checkoutAtBaseRevision(steps, context);
  for (const scriptName of scriptNames) {
    const step = steps.find(
      (candidate) =>
        typeof candidate.run === 'string' &&
        candidate.run.includes(`scripts/${scriptName}`),
    );
    if (step === undefined) {
      throw new Error(`${context} does not run scripts/${scriptName}`);
    }
    expect(step.run).toContain(`${baseCheckoutPath}/scripts/${scriptName}`);
  }
};

describe('workflow security hardening', () => {
  test('runs every pull-request check script from the base revision checkout', () => {
    const workflow = readWorkflow('.github/workflows/umino-project.yml');
    const job = asJobs(workflow, '.github/workflows/umino-project.yml')[
      'umino-job'
    ];
    if (job === undefined) throw new Error('umino-job was not found');
    assertRunsFromBaseRevision(
      asSteps(job, 'umino-job'),
      [
        'check-dont-merge-marker.sh',
        'reject-bare-issue-number-references.sh',
        'pull-request-title-check.sh',
        'pull-request-commit-lint.sh',
        'pull-request-gitleaks.sh',
        'check-pull-request-linked-issues-runner.sh',
        'pull-request-check-gate.sh',
      ],
      'umino-project.yml umino-job',
    );
  });

  test('hardens title recheck and runs its script from the base revision', () => {
    const workflow = readWorkflow(
      '.github/workflows/pull-request-title-recheck.yml',
    );
    const jobs = asJobs(
      workflow,
      '.github/workflows/pull-request-title-recheck.yml',
    );
    const job = jobs['recheck-title'];
    if (job === undefined) throw new Error('recheck-title was not found');
    const steps = asSteps(job, 'recheck-title');
    const firstStep = steps[0];
    if (firstStep === undefined) throw new Error('recheck-title has no steps');
    expect(firstStep.uses).toMatch(
      /^step-security\/harden-runner@[0-9a-f]{40}$/,
    );
    expect(firstStep.with).toEqual({ 'egress-policy': 'audit' });
    assertRunsFromBaseRevision(
      steps,
      ['pull-request-title-recheck.sh'],
      'pull-request-title-recheck.yml recheck-title',
    );
  });

  test('does not expose the token-bearing origin URL in repository management runs', () => {
    const workflow = readWorkflow('.github/workflows/repositories-management.yml');
    const jobs = asJobs(workflow, '.github/workflows/repositories-management.yml');
    const runScripts = Object.values(jobs).flatMap((job) =>
      asSteps(job, 'repositories-management job').flatMap((step) =>
        typeof step.run === 'string' ? [step.run] : [],
      ),
    );
    expect(runScripts.some((run) => run.includes('git remote -v'))).toBe(false);
    expect(runScripts.some((run) => run.includes('git remote show origin'))).toBe(false);
  });

  test('passes the label-sync token through the shell environment', () => {
    const workflow = readWorkflow('.github/workflows/repositories-management.yml');
    const job = asJobs(workflow, '.github/workflows/repositories-management.yml')[
      'label-sync'
    ];
    if (job === undefined) throw new Error('label-sync was not found');
    const steps = asSteps(job, 'label-sync');
    const syncStep = steps.find((step) => step.name === 'Sync Labels');
    if (syncStep === undefined) throw new Error('Sync Labels step was not found');
    expect(syncStep.env).toEqual({ GH_TOKEN: '${{ secrets.GH_TOKEN }}' });
    expect(syncStep.run).toContain('--access-token "$GH_TOKEN"');
    expect(syncStep.run).not.toContain('${{ env.GH_TOKEN }}');
  });
});
