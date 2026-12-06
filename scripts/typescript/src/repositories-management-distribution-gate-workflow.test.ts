import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

const workflowPath = path.join(
  __dirname,
  '../../../.github/workflows/repositories-management.yml',
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parsedWorkflow: Record<string, unknown> = (() => {
  const workflow: unknown = yaml.load(fs.readFileSync(workflowPath, 'utf8'));
  if (!isRecord(workflow)) throw new Error('workflow is not a map');
  return workflow;
})();

const getJob = (jobName: string): Record<string, unknown> => {
  const jobs = parsedWorkflow.jobs;
  if (!isRecord(jobs)) throw new Error('jobs were not found');
  const job = jobs[jobName];
  if (!isRecord(job)) throw new Error(`job ${jobName} was not found`);
  return job;
};

const getTriggers = (): Record<string, unknown> => {
  const triggers = parsedWorkflow.on ?? parsedWorkflow['true'];
  if (!isRecord(triggers)) throw new Error('on block was not found');
  return triggers;
};

type NeedState = {
  result: string;
  outputs: Record<string, string>;
};

const resolveReference = (
  reference: string,
  needs: Record<string, NeedState>,
): string => {
  const segments = reference.split('.');
  if (segments[0] !== 'needs' || segments.length < 3) {
    throw new Error(`unsupported reference: ${reference}`);
  }
  const need = needs[segments[1]];
  if (need === undefined) return '';
  if (segments[2] === 'result' && segments.length === 3) return need.result;
  if (segments[2] === 'outputs' && segments.length === 4) {
    return need.outputs[segments[3]] ?? '';
  }
  throw new Error(`unsupported reference: ${reference}`);
};

const evaluateExpression = (
  expression: string,
  needs: Record<string, NeedState>,
): boolean => {
  const wrapped = /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(expression);
  const inner = (wrapped ? wrapped[1] : expression).trim();
  if (/\b(success|failure|always|cancelled)\s*\(/.test(inner)) {
    throw new Error(`status functions are not supported: ${inner}`);
  }
  const comparison = /^([A-Za-z0-9_.-]+)\s*(==|!=)\s*'([^']*)'$/.exec(inner);
  if (!comparison) throw new Error(`unsupported expression: ${inner}`);
  const left = resolveReference(comparison[1], needs);
  const equal = left.toLowerCase() === comparison[3].toLowerCase();
  const conditionHolds = comparison[2] === '==' ? equal : !equal;
  const implicitSuccess = Object.values(needs).every(
    (need) => need.result === 'success',
  );
  return implicitSuccess && conditionHolds;
};

const getNeeds = (job: Record<string, unknown>): string[] => {
  const needs = job.needs;
  if (typeof needs === 'string') return [needs];
  if (Array.isArray(needs) && needs.every((n) => typeof n === 'string')) {
    return needs;
  }
  throw new Error('needs were not found');
};

const getIf = (job: Record<string, unknown>): string => {
  const condition = job.if;
  if (typeof condition !== 'string') throw new Error('if was not found');
  return condition;
};

const jobRuns = (
  jobName: string,
  states: Record<string, NeedState>,
): boolean => {
  const job = getJob(jobName);
  const declared = getNeeds(job);
  const needs: Record<string, NeedState> = {};
  declared.forEach((name) => {
    const state = states[name];
    if (state === undefined) throw new Error(`no state given for ${name}`);
    needs[name] = state;
  });
  return evaluateExpression(getIf(job), needs);
};

const gate = (result: string, distribute?: string): NeedState => ({
  result,
  outputs: distribute === undefined ? {} : { distribute },
});

const successful: NeedState = { result: 'success', outputs: {} };

test('the push trigger is removed', () => {
  expect(Object.keys(getTriggers())).not.toContain('push');
});

test('the schedule is daily at 15:00 UTC', () => {
  const schedule = getTriggers().schedule;
  expect(schedule).toEqual([{ cron: '0 15 * * *' }]);
});

test('workflow_dispatch is available', () => {
  expect(Object.keys(getTriggers())).toContain('workflow_dispatch');
});

test('the distribution gate job has a short timeout', () => {
  const timeout = getJob('distribution-gate')['timeout-minutes'];
  expect(typeof timeout).toBe('number');
  expect(Number(timeout)).toBeLessThanOrEqual(7);
});

const distributedJobs = [
  'update-repos',
  'dependency-pull-request-approval',
  'label-sync',
  'secrets-sync',
  'repository-config',
];

describe.each(distributedJobs)('%s', (jobName) => {
  const needsFor = (
    gateState: NeedState,
    updateReposState: NeedState,
  ): Record<string, NeedState> => ({
    'distribution-gate': gateState,
    'update-repos': updateReposState,
  });

  test.each([
    {
      name: 'runs when the gate allows distribution',
      gateState: gate('success', 'true'),
      expected: true,
    },
    {
      name: 'is skipped when the gate declines distribution',
      gateState: gate('success', 'false'),
      expected: false,
    },
    {
      name: 'is skipped when the gate failed',
      gateState: gate('failure'),
      expected: false,
    },
    {
      name: 'is skipped when the gate was skipped',
      gateState: gate('skipped'),
      expected: false,
    },
  ])('$name', ({ gateState, expected }) => {
    expect(jobRuns(jobName, needsFor(gateState, successful))).toBe(expected);
  });

  test('waits for the gate', () => {
    expect(getNeeds(getJob(jobName))).toContain('distribution-gate');
  });
});

describe('repository-config', () => {
  test.each([
    { name: 'update-repos failed', result: 'failure' },
    { name: 'update-repos was skipped', result: 'skipped' },
    { name: 'update-repos was cancelled', result: 'cancelled' },
  ])('is skipped when $name', ({ result }) => {
    expect(
      jobRuns('repository-config', {
        'distribution-gate': gate('success', 'true'),
        'update-repos': { result, outputs: {} },
      }),
    ).toBe(false);
  });

  test('waits for update-repos', () => {
    expect(getNeeds(getJob('repository-config'))).toContain('update-repos');
  });
});
