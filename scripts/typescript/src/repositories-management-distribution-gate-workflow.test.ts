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

const evaluateComparison = (
  comparisonText: string,
  needs: Record<string, NeedState>,
): boolean => {
  const comparison = /^([A-Za-z0-9_.-]+)\s*(==|!=)\s*'([^']*)'$/.exec(
    comparisonText,
  );
  if (!comparison) throw new Error(`unsupported expression: ${comparisonText}`);
  const left = resolveReference(comparison[1], needs);
  const equal = left.toLowerCase() === comparison[3].toLowerCase();
  return comparison[2] === '==' ? equal : !equal;
};

const evaluateExpression = (
  expression: string,
  needs: Record<string, NeedState>,
  cancelled = false,
): boolean => {
  const wrapped = /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(expression);
  const inner = (wrapped ? wrapped[1] : expression).trim();
  const splitAtTopLevel = (value: string, operator: string): string[] => {
    const terms: string[] = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index <= value.length - operator.length; index += 1) {
      if (value[index] === '(') depth += 1;
      if (value[index] === ')') depth -= 1;
      if (
        depth === 0 &&
        value.slice(index, index + operator.length) === operator
      ) {
        terms.push(value.slice(start, index).trim());
        start = index + operator.length;
        index += operator.length - 1;
      }
    }
    terms.push(value.slice(start).trim());
    return terms;
  };
  const stripOuterParentheses = (value: string): string => {
    if (!value.startsWith('(') || !value.endsWith(')')) return value;
    let depth = 0;
    for (let index = 0; index < value.length; index += 1) {
      if (value[index] === '(') depth += 1;
      if (value[index] === ')') depth -= 1;
      if (depth === 0 && index < value.length - 1) return value;
    }
    return value.slice(1, -1).trim();
  };
  const evaluateTerm = (term: string): boolean => {
    const unwrapped = stripOuterParentheses(term);
    const orTerms = splitAtTopLevel(unwrapped, '||');
    if (orTerms.length > 1) return orTerms.some(evaluateTerm);
    const andTerms = splitAtTopLevel(unwrapped, '&&');
    if (andTerms.length > 1) return andTerms.every(evaluateTerm);
    if (unwrapped === 'always()') return true;
    if (unwrapped === '!cancelled()') return !cancelled;
    return evaluateComparison(unwrapped, needs);
  };
  const conditionHolds = evaluateTerm(inner);
  const hasStatusFunction = /\b(success|failure|cancelled|always)\s*\(/.test(
    inner,
  );
  const implicitSuccess =
    hasStatusFunction ||
    Object.values(needs).every((need) => need.result === 'success');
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
  cancelled = false,
): boolean => {
  const job = getJob(jobName);
  const declared = getNeeds(job);
  const needs: Record<string, NeedState> = {};
  declared.forEach((name) => {
    const state = states[name];
    if (state === undefined) throw new Error(`no state given for ${name}`);
    needs[name] = state;
  });
  return evaluateExpression(getIf(job), needs, cancelled);
};

const gate = (result: string, distribute?: string): NeedState => ({
  result,
  outputs: distribute === undefined ? {} : { distribute },
});

const successful: NeedState = { result: 'success', outputs: {} };

const distributedJobs = [
  'update-repos',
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
});

describe('repository-config', () => {
  const repositoryConfigCases: Array<{
    name: string;
    updateRepos: NeedState;
    expected: boolean;
  }> = [
    {
      name: 'update-repos succeeded',
      updateRepos: { result: 'success', outputs: {} },
      expected: true,
    },
    {
      name: 'update-repos failed after an unreadable variable',
      updateRepos: {
        result: 'failure',
        outputs: { unreadable_variables: 'true' },
      },
      expected: true,
    },
    {
      name: 'update-repos failed for another reason',
      updateRepos: { result: 'failure', outputs: {} },
      expected: false,
    },
    {
      name: 'update-repos was skipped',
      updateRepos: { result: 'skipped', outputs: {} },
      expected: false,
    },
    {
      name: 'update-repos was cancelled',
      updateRepos: { result: 'cancelled', outputs: {} },
      expected: false,
    },
  ];

  test.each(repositoryConfigCases)('$name', ({ updateRepos, expected }) => {
    expect(
      jobRuns('repository-config', {
        'distribution-gate': gate('success', 'true'),
        'update-repos': updateRepos,
      }),
    ).toBe(expected);
  });

  test('is skipped when the run is cancelled', () => {
    expect(
      jobRuns(
        'repository-config',
        {
          'distribution-gate': gate('success', 'true'),
          'update-repos': {
            result: 'failure',
            outputs: { unreadable_variables: 'true' },
          },
        },
        true,
      ),
    ).toBe(false);
  });
});

describe('dependency-pull-request-approval', () => {
  test('waits for update-repos to finish before approving the pull requests it created', () => {
    expect(getNeeds(getJob('dependency-pull-request-approval'))).toEqual(
      expect.arrayContaining(['distribution-gate', 'update-repos']),
    );
  });

  const runsWith = (
    gateState: NeedState,
    updateReposState: NeedState,
  ): boolean =>
    jobRuns('dependency-pull-request-approval', {
      'distribution-gate': gateState,
      'update-repos': updateReposState,
    });

  test.each([
    {
      name: 'runs when update-repos succeeded',
      updateRepos: { result: 'success', outputs: {} },
      expected: true,
    },
    {
      name: 'still runs when update-repos failed partway',
      updateRepos: { result: 'failure', outputs: {} },
      expected: true,
    },
    {
      name: 'is skipped when update-repos was cancelled',
      updateRepos: { result: 'cancelled', outputs: {} },
      expected: false,
    },
  ])('$name', ({ updateRepos, expected }) => {
    expect(runsWith(gate('success', 'true'), updateRepos)).toBe(expected);
  });

  test.each([
    {
      name: 'the gate declined distribution',
      gateState: gate('success', 'false'),
    },
    { name: 'the gate failed', gateState: gate('failure') },
    { name: 'the gate was skipped', gateState: gate('skipped') },
  ])('is skipped when $name', ({ gateState }) => {
    expect(runsWith(gateState, successful)).toBe(false);
  });
});
