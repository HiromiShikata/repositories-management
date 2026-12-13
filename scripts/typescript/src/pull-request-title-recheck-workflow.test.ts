import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

const workflowContent = fs.readFileSync(
  path.join(
    __dirname,
    '../../../.github/workflows/pull-request-title-recheck.yml',
  ),
  'utf8',
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const workflow = (() => {
  const parsed: unknown = yaml.load(workflowContent);
  if (!isRecord(parsed)) throw new Error('workflow is not a map');
  return parsed;
})();

const jobIfExpression = (() => {
  if (!isRecord(workflow.jobs) || !isRecord(workflow.jobs['recheck-title'])) {
    throw new Error('recheck-title job was not found');
  }
  const condition = workflow.jobs['recheck-title'].if;
  if (typeof condition !== 'string') {
    throw new Error('recheck-title if expression was not found');
  }
  return condition;
})();

type SimulatedEditedEvent = {
  titleChanged?: boolean;
  baseChanged?: boolean;
  actor: string;
  repository: string;
};

const evaluateJobCondition = (event: SimulatedEditedEvent): boolean => {
  const substituted = jobIfExpression
    .replace(
      /github\.event\.changes\.title/g,
      String(event.titleChanged ?? false),
    )
    .replace(
      /github\.event\.changes\.base/g,
      String(event.baseChanged ?? false),
    )
    .replace(/github\.actor/g, JSON.stringify(event.actor))
    .replace(/github\.repository/g, JSON.stringify(event.repository));
  const result: unknown = eval(substituted);
  if (typeof result !== 'boolean') {
    throw new Error(`Expected boolean result, got ${String(result)}`);
  }
  return result;
};

describe('pull-request-title-recheck.yml', () => {
  test('listens only for edited pull request events', () => {
    const triggers = workflow.on;
    if (!isRecord(triggers) || !isRecord(triggers.pull_request)) {
      throw new Error('pull_request trigger was not found');
    }
    expect(triggers.pull_request.types).toEqual(['edited']);
  });

  const conditionCases: [string, Partial<SimulatedEditedEvent>, boolean][] = [
    ['title change', { titleChanged: true }, true],
    ['base change', { baseChanged: true }, true],
    ['body-only edit', {}, false],
    [
      'dependabot actor',
      { titleChanged: true, actor: 'dependabot[bot]' },
      false,
    ],
    ['renovate actor', { titleChanged: true, actor: 'renovate[bot]' }, false],
    [
      'app dependabot actor',
      { titleChanged: true, actor: 'app/dependabot' },
      false,
    ],
    [
      'test repository',
      { titleChanged: true, repository: 'HiromiShikata/test-repository' },
      false,
    ],
  ];

  test.each(conditionCases)(
    'evaluates %s correctly',
    (_name, overrides, expected) => {
      expect(
        evaluateJobCondition({
          actor: 'HiromiShikata',
          repository: 'HiromiShikata/umino-corporait-operation',
          ...overrides,
        }),
      ).toBe(expected);
    },
  );
});
