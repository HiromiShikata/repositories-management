import { execSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as yaml from 'js-yaml';
import * as os from 'os';
import * as path from 'path';

const clearNextActionDateExpressionValues: Record<string, string> = {
  'github.repository': 'StubOwner/stub-repo',
  'env.project_v2_id': 'PVT_stubProjectId',
  'env.field_id': 'PVTF_stubFieldId',
};

const clearNextActionDateRunScript = (workflowContent: string): string => {
  const lines = workflowContent.split('\n');
  const moveToAwaitingWorkspaceLineIndex = lines.findIndex((line) =>
    line.includes('- name: Move issue to'),
  );
  const runLineIndex = lines.findIndex(
    (line, index) =>
      index > moveToAwaitingWorkspaceLineIndex && line.trim() === '- run: |',
  );
  const bodyIndent = lines[runLineIndex].indexOf('run:') + 2;
  const bodyLines: string[] = [];
  for (let index = runLineIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() !== '' && !line.startsWith(' '.repeat(bodyIndent))) {
      break;
    }
    bodyLines.push(line.slice(bodyIndent));
  }
  return bodyLines
    .join('\n')
    .replace(/\$\{\{([^}]*)\}\}/g, (_match: string, inner: string): string => {
      const expression = inner.trim();
      const value = clearNextActionDateExpressionValues[expression];
      if (value === undefined) {
        throw new Error(`Unhandled workflow expression: ${expression}`);
      }
      return value;
    });
};

const curlStubForClearNextActionDate = `#!/bin/bash
PREV_ARG=""
DATA_ARG=""
for ARG in "$@"; do
  case "$PREV_ARG" in
    --data|-d)
      DATA_ARG="$ARG"
      ;;
  esac
  PREV_ARG="$ARG"
done

N=$(cat "$STUB_CURL_DATA_DIR/count" 2>/dev/null || echo 0)
N=$((N+1))
echo "$N" > "$STUB_CURL_DATA_DIR/count"
printf '%s' "$DATA_ARG" > "$STUB_CURL_DATA_DIR/$N"

if echo "$DATA_ARG" | grep -q "clearProjectV2ItemFieldValue"; then
  echo '{"data":{"clearProjectV2ItemFieldValue":{"clientMutationId":null}}}'
elif echo "$DATA_ARG" | grep -q "pullRequest"; then
  echo '{"data":{"repository":{"pullRequest":{"projectItems":{"nodes":[{"id":"PVTI_stubItemId"}]}}}}}'
else
  echo '{"data":{"repository":{"issue":{"projectItems":{"nodes":[{"id":"PVTI_stubItemId"}]}}}}}'
fi
`;

const runClearNextActionDateStep = (
  workflowContent: string,
  eventName: string,
  prNumber: string,
  issueNumber: string,
  clearFieldId = 'PVTF_stubFieldId',
): { exitCode: number | null; stderr: string; firstQueryData: string } => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'clear-next-action-'));
  try {
    const stubDirectory = path.join(sandbox, 'bin');
    fs.mkdirSync(stubDirectory);
    const curlStubPath = path.join(stubDirectory, 'curl');
    fs.writeFileSync(curlStubPath, curlStubForClearNextActionDate, {
      mode: 0o755,
    });
    const curlDataDir = path.join(sandbox, 'curl-data');
    fs.mkdirSync(curlDataDir);
    const scriptPath = path.join(sandbox, 'step.sh');
    fs.writeFileSync(scriptPath, clearNextActionDateRunScript(workflowContent));
    const result = spawnSync('bash', ['-e', scriptPath], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${stubDirectory}:${process.env.PATH ?? ''}`,
        GH_PROJECT_TOKEN: 'stub_token',
        EVENT_NAME: eventName,
        PR_NUMBER: prNumber,
        ISSUE_NUMBER: issueNumber,
        PROJECT_V2_ID: 'PVT_stubProjectId',
        CLEAR_FIELD_ID: clearFieldId,
        STUB_CURL_DATA_DIR: curlDataDir,
      },
    });
    const firstDataPath = path.join(curlDataDir, '1');
    const firstQueryData = fs.existsSync(firstDataPath)
      ? fs.readFileSync(firstDataPath, 'utf8')
      : '';
    return {
      exitCode: result.status,
      stderr: result.stderr,
      firstQueryData,
    };
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
};

type SimulatedGithubEvent = {
  eventName: string;
  issueState: string | null;
  pullRequestState: string | null;
  action: string;
  repository?: string;
  actor?: string;
  pullRequestAuthorLogin?: string | null;
  pullRequestChecksInRepositoryCi?: string;
};

const extractStepBlockText = (
  workflowContent: string,
  stepStartMarker: string,
  stepEndMarker: string,
): string => {
  const stepStart = workflowContent.indexOf(stepStartMarker);
  const stepEnd = workflowContent.indexOf(
    stepEndMarker,
    stepStart + stepStartMarker.length,
  );
  return workflowContent.slice(stepStart, stepEnd);
};

const extractJobIfConditionText = (
  workflowContent: string,
  jobNameMarker: string,
): string => {
  const lines = workflowContent.split('\n');
  const jobLineIndex = lines.findIndex((line) => line.includes(jobNameMarker));
  const ifLineIndex = lines.findIndex(
    (line, index) => index > jobLineIndex && line.trim().startsWith('if:'),
  );
  const bodyIndent = lines[ifLineIndex].indexOf('if:') + 2;
  const conditionLines = [lines[ifLineIndex]];
  for (let index = ifLineIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() !== '' && !line.startsWith(' '.repeat(bodyIndent))) {
      break;
    }
    conditionLines.push(line);
  }
  return conditionLines.join('\n');
};

const extractIfConditionText = (stepBlock: string): string =>
  stepBlock.slice(stepBlock.indexOf('if:'));

const extractIfExpressionText = (ifConditionText: string): string => {
  const lines = ifConditionText.split('\n');
  const ifIndent = lines[0].length - lines[0].trimStart().length;
  const expressionLines: string[] = [];
  for (const line of lines.slice(1)) {
    if (line.trim() === '') continue;
    if (/^(run|uses|with|env|name|id|continue-on-error|timeout-minutes):/.test(line.trim())) {
      break;
    }
    const indent = line.length - line.trimStart().length;
    if (indent <= ifIndent) break;
    expressionLines.push(line.trim());
  }
  return expressionLines.join(' ');
};

const substituteGithubEventIdentifiers = (
  expressionText: string,
  event: SimulatedGithubEvent,
): string =>
  expressionText
    .replace(/github\.event_name/g, JSON.stringify(event.eventName))
    .replace(/github\.event\.issue\.state/g, JSON.stringify(event.issueState))
    .replace(
      /github\.event\.pull_request\.state/g,
      JSON.stringify(event.pullRequestState),
    )
    .replace(/github\.event\.action/g, JSON.stringify(event.action))
    .replace(
      /github\.event\.pull_request\.user\.login/g,
      event.pullRequestAuthorLogin === undefined
        ? 'undefined'
        : JSON.stringify(event.pullRequestAuthorLogin),
    )
    .replace(
      /github\.repository/g,
      event.repository === undefined
        ? 'undefined'
        : JSON.stringify(event.repository),
    )
    .replace(
      /github\.actor/g,
      event.actor === undefined ? 'undefined' : JSON.stringify(event.actor),
    )
    .replace(
      /vars\.PULL_REQUEST_CHECKS_IN_REPOSITORY_CI/g,
      JSON.stringify(event.pullRequestChecksInRepositoryCi ?? ''),
    )
    .replace(/always\(\)/g, 'true');

const isBooleanValue = (value: unknown): value is boolean =>
  typeof value === 'boolean';

const evaluateSubstitutedBooleanExpression = (
  expressionText: string,
): boolean => {
  const evaluated: unknown = eval(expressionText);
  if (!isBooleanValue(evaluated)) {
    throw new Error(
      `Expected a boolean result for expression "${expressionText}", got: ${String(evaluated)}`,
    );
  }
  return evaluated;
};

const evaluateIfConditionForSimulatedEvent = (
  ifConditionText: string,
  event: SimulatedGithubEvent,
): boolean => {
  const expressionText = extractIfExpressionText(ifConditionText);
  const substitutedExpressionText = substituteGithubEventIdentifiers(
    expressionText,
    event,
  );
  return evaluateSubstitutedBooleanExpression(substitutedExpressionText);
};

type ParsedWorkflowStep = {
  name?: unknown;
  run?: unknown;
  env?: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isParsedWorkflowStep = (value: unknown): value is ParsedWorkflowStep =>
  isRecord(value);

const extractParsedWorkflowStep = (
  workflowContent: string,
  stepName: string,
): ParsedWorkflowStep => {
  const workflow = yaml.load(workflowContent);
  if (!isRecord(workflow) || !isRecord(workflow.jobs)) {
    throw new Error('workflow has no jobs map');
  }
  const uminoJob = workflow.jobs['umino-job'];
  if (!isRecord(uminoJob) || !Array.isArray(uminoJob.steps)) {
    throw new Error('umino-job has no steps list');
  }
  const step = uminoJob.steps.find(
    (candidate): candidate is ParsedWorkflowStep =>
      isParsedWorkflowStep(candidate) && candidate.name === stepName,
  );
  if (!step) throw new Error(`workflow step was not found: ${stepName}`);
  return step;
};

const extractOutcomeEnvironment = (
  step: ParsedWorkflowStep,
): Record<string, string> => {
  if (!step.env || typeof step.env !== 'object' || Array.isArray(step.env)) {
    throw new Error('pull request check gate step has no environment map');
  }
  const outcomeEnvironment: Record<string, string> = {};
  for (const [environmentName, expression] of Object.entries(step.env)) {
    if (!environmentName.endsWith('_OUTCOME') || typeof expression !== 'string') {
      throw new Error(`unexpected pull request check gate environment: ${environmentName}`);
    }
    const match = expression.match(/^\$\{\{ steps\.([^.]+)\.outcome \}\}$/);
    if (!match) throw new Error(`unexpected outcome expression: ${expression}`);
    outcomeEnvironment[match[1]] = environmentName;
  }
  return outcomeEnvironment;
};

const outcomeEnvironmentNameForCheck = (
  outcomeEnvironment: Record<string, string>,
  checkId: string,
): string =>
  outcomeEnvironment[checkId] ??
  `${checkId.replace(/-/g, '_').toUpperCase()}_OUTCOME`;

describe('umino-project.yml workflow', () => {
  const workflowContent = fs.readFileSync(
    path.join(__dirname, '../../../.github/workflows/umino-project.yml'),
    'utf8',
  );

  test('parses the combined umino job and the separate linked-issues job', () => {
    const workflow = yaml.load(workflowContent);
    if (!isRecord(workflow) || !isRecord(workflow.jobs)) {
      throw new Error('workflow has no jobs map');
    }
    expect(isRecord(workflow.jobs['umino-job'])).toBe(true);
    expect(isRecord(workflow.jobs.check_pull_requests_to_link_issues)).toBe(true);
  });

  test('scopes the linked-issues GitHub App token to read-only permissions', () => {
    const workflow: unknown = yaml.load(workflowContent);
    const jobs =
      isRecord(workflow) && isRecord(workflow.jobs) ? workflow.jobs : {};
    const job = isRecord(jobs.check_pull_requests_to_link_issues)
      ? jobs.check_pull_requests_to_link_issues
      : {};
    const steps: unknown[] = Array.isArray(job.steps) ? job.steps : [];
    const appTokenStep = steps.find(
      (step) => isRecord(step) && step.id === 'app-token',
    );
    const permissions =
      isRecord(appTokenStep) && isRecord(appTokenStep.with)
        ? appTokenStep.with
        : {};

    expect({
      'permission-contents': permissions['permission-contents'],
      'permission-issues': permissions['permission-issues'],
    }).toEqual({
      'permission-contents': 'read',
      'permission-issues': 'read',
    });
    expect(
      Object.entries(permissions).filter(
        ([key, value]) => key.startsWith('permission-') && value === 'write',
      ),
    ).toEqual([]);
  });

  describe('pull request check failure gate', () => {
    const gateStep = extractParsedWorkflowStep(
      workflowContent,
      'Fail when a pull request check failed',
    );
    const gateRun = gateStep.run;
    if (typeof gateRun !== 'string') throw new Error('pull request check gate has no run block');
    const outcomeEnvironment = extractOutcomeEnvironment(gateStep);
    const checkIds = [
      'dont-merge',
      'bare-issue',
      'commit-lint-title',
      'commit-lint-run',
      'gitleaks-download',
      'gitleaks-run',
      'linked-issues',
    ];

    test('declares the outcome environment for each pull request check', () => {
      expect(outcomeEnvironment).toEqual({
        'dont-merge': 'DONT_MERGE_OUTCOME',
        'bare-issue': 'BARE_ISSUE_OUTCOME',
        'commit-lint-title': 'COMMIT_LINT_TITLE_OUTCOME',
        'commit-lint-run': 'COMMIT_LINT_RUN_OUTCOME',
        'commit-lint-checkout': 'COMMIT_LINT_CHECKOUT_OUTCOME',
        'gitleaks-download': 'GITLEAKS_DOWNLOAD_OUTCOME',
        'gitleaks-run': 'GITLEAKS_RUN_OUTCOME',
        'linked-issues': 'LINKED_ISSUES_OUTCOME',
        'linked-issues-checkout': 'LINKED_ISSUES_CHECKOUT_OUTCOME',
      });
    });

    const gateCases: {
      name: string;
      outcomeOverrides: Record<string, string>;
      expectedExitCode: number;
      expectedOutput: string[];
    }[] = [
      {
        name: 'passes when every outcome is success or skipped',
        outcomeOverrides: {},
        expectedExitCode: 0,
        expectedOutput: [],
      },
      ...checkIds.map((checkId) => ({
        name: `fails when ${checkId} fails`,
        outcomeOverrides: { [checkId]: 'failure' },
        expectedExitCode: 1,
        expectedOutput: [`Pull request check failed: ${checkId}`],
      })),
      {
        name: 'fails when the commit-lint checkout fails',
        outcomeOverrides: { 'commit-lint-checkout': 'failure' },
        expectedExitCode: 1,
        expectedOutput: ['Pull request check failed: commit-lint-checkout'],
      },
      {
        name: 'fails when the linked-issues checkout fails',
        outcomeOverrides: { 'linked-issues-checkout': 'failure' },
        expectedExitCode: 1,
        expectedOutput: ['Pull request check failed: linked-issues-checkout'],
      },
      {
        name: 'fails when dont-merge is cancelled',
        outcomeOverrides: { 'dont-merge': 'cancelled' },
        expectedExitCode: 1,
        expectedOutput: ['Pull request check failed: dont-merge'],
      },
    ];

    test.each(gateCases)('$name', ({ outcomeOverrides, expectedExitCode, expectedOutput }) => {
      const environment = Object.fromEntries(
        Object.entries(outcomeEnvironment).map(([checkId, environmentName]) => [
          environmentName,
          checkId === 'linked-issues' ? 'skipped' : 'success',
        ]),
      );
      for (const [checkId, outcome] of Object.entries(outcomeOverrides)) {
        environment[outcomeEnvironmentNameForCheck(outcomeEnvironment, checkId)] = outcome;
      }
      const result = spawnSync('bash', ['--noprofile', '--norc', '-c', gateRun], {
        encoding: 'utf8',
        env: { ...process.env, ...environment },
      });

      expect(result.status).toBe(expectedExitCode);
      for (const outputLine of expectedOutput) expect(result.stdout).toContain(outputLine);
      if (expectedOutput.length === 0) expect(result.stdout).toBe('');
    });
  });

  describe('umino-job condition', () => {
    const uminoJobIfCondition = extractJobIfConditionText(
      workflowContent,
      'umino-job:',
    );
    const baseSimulatedEvent: SimulatedGithubEvent = {
      eventName: 'issues',
      issueState: 'open',
      pullRequestState: null,
      action: 'opened',
      repository: 'HiromiShikata/some-repo',
      actor: 'HiromiShikata',
    };

    test('runs for a normal actor in a normal repository', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        uminoJobIfCondition,
        baseSimulatedEvent,
      );

      expect(conditionResult).toBe(true);
    });

    test('excludes dependabot[bot] actor', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        uminoJobIfCondition,
        { ...baseSimulatedEvent, actor: 'dependabot[bot]' },
      );

      expect(conditionResult).toBe(false);
    });

    test('excludes app/dependabot actor', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        uminoJobIfCondition,
        { ...baseSimulatedEvent, actor: 'app/dependabot' },
      );

      expect(conditionResult).toBe(false);
    });

    test('is skipped inside HiromiShikata/test-repository', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        uminoJobIfCondition,
        { ...baseSimulatedEvent, repository: 'HiromiShikata/test-repository' },
      );

      expect(conditionResult).toBe(false);
    });

    const eventGatingCases: {
      name: string;
      eventName: string;
      action: string;
      expected: boolean;
    }[] = [
      {
        name: 'runs for an issue opened event',
        eventName: 'issues',
        action: 'opened',
        expected: true,
      },
      {
        name: 'runs for an issue reopened event',
        eventName: 'issues',
        action: 'reopened',
        expected: true,
      },
      {
        name: 'runs for a pull request opened event',
        eventName: 'pull_request',
        action: 'opened',
        expected: true,
      },
      {
        name: 'runs for a pull request synchronize event',
        eventName: 'pull_request',
        action: 'synchronize',
        expected: true,
      },
      {
        name: 'runs for a pull request edited event',
        eventName: 'pull_request',
        action: 'edited',
        expected: true,
      },
      {
        name: 'runs for a pull request reopened event',
        eventName: 'pull_request',
        action: 'reopened',
        expected: true,
      },
      {
        name: 'skips a pull request review_requested event',
        eventName: 'pull_request',
        action: 'review_requested',
        expected: false,
      },
      {
        name: 'skips a pull request labeled event',
        eventName: 'pull_request',
        action: 'labeled',
        expected: false,
      },
      {
        name: 'skips an issue edited event',
        eventName: 'issues',
        action: 'edited',
        expected: false,
      },
    ];

    test('runs for issue opened/reopened and pull request opened, reopened, edited, and synchronize events only', () => {
      const actualResults = eventGatingCases.map((testCase) => ({
        name: testCase.name,
        result: evaluateIfConditionForSimulatedEvent(uminoJobIfCondition, {
          ...baseSimulatedEvent,
          eventName: testCase.eventName,
          action: testCase.action,
        }),
      }));

      expect(actualResults).toEqual(
        eventGatingCases.map((testCase) => ({
          name: testCase.name,
          result: testCase.expected,
        })),
      );
    });

    test.each([
      ['opened', 'HiromiShikata', 'HiromiShikata/some-repo', true],
      ['reopened', 'HiromiShikata', 'HiromiShikata/some-repo', true],
      ['edited', 'HiromiShikata', 'HiromiShikata/some-repo', true],
      ['synchronize', 'HiromiShikata', 'HiromiShikata/some-repo', true],
      ['opened', 'dependabot[bot]', 'HiromiShikata/some-repo', true],
      ['opened', 'HiromiShikata', 'HiromiShikata/test-repository', true],
    ])(
      'pull_request %s by %s in %s evaluates to %s',
      (action, actor, repository, expected) => {
        expect(
          evaluateIfConditionForSimulatedEvent(uminoJobIfCondition, {
            ...baseSimulatedEvent,
            eventName: 'pull_request',
            issueState: null,
            pullRequestState: 'open',
            action,
            actor,
            repository,
          }),
        ).toBe(expected);
      },
    );

    const variableIndependenceCases: {
      name: string;
      event: SimulatedGithubEvent;
    }[] = [
      {
        name: 'pull_request opened event',
        event: {
          ...baseSimulatedEvent,
          eventName: 'pull_request',
          issueState: null,
          pullRequestState: 'open',
          action: 'opened',
          pullRequestAuthorLogin: 'HiromiShikata',
        },
      },
      {
        name: 'issues opened event',
        event: baseSimulatedEvent,
      },
    ];

    test.each(variableIndependenceCases)(
      'gives the same result with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI unset and true for $name',
      ({ event }) => {
        const resultWhenVariableUnset = evaluateIfConditionForSimulatedEvent(
          uminoJobIfCondition,
          event,
        );
        const resultWhenVariableTrue = evaluateIfConditionForSimulatedEvent(
          uminoJobIfCondition,
          { ...event, pullRequestChecksInRepositoryCi: 'true' },
        );

        expect({
          variableUnset: resultWhenVariableUnset,
          variableTrue: resultWhenVariableTrue,
        }).toEqual({ variableUnset: true, variableTrue: true });
      },
    );
  });

  describe('check_pull_requests_to_link_issues job condition', () => {
    const checkJobIfCondition = extractJobIfConditionText(
      workflowContent,
      'check_pull_requests_to_link_issues:',
    );
    const baseSimulatedEvent: SimulatedGithubEvent = {
      eventName: 'pull_request',
      issueState: null,
      pullRequestState: 'open',
      action: 'edited',
      repository: 'HiromiShikata/some-repo',
      actor: 'HiromiShikata',
      pullRequestAuthorLogin: 'HiromiShikata',
    };

    test('runs on edited event after implementation changes the PR body', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        baseSimulatedEvent,
      );

      expect(conditionResult).toBe(true);
    });

    test('runs on synchronize event after impl agent pushes commits', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, action: 'synchronize' },
      );

      expect(conditionResult).toBe(true);
    });

    test('runs on reopened event', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, action: 'reopened' },
      );

      expect(conditionResult).toBe(true);
    });

    test('skips opened event so impl agent can edit PR body before check runs', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, action: 'opened' },
      );

      expect(conditionResult).toBe(false);
    });

    test('skips labeled event so impl agent can edit PR body before check runs', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, action: 'labeled' },
      );

      expect(conditionResult).toBe(false);
    });

    test('only runs on pull_request events', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, eventName: 'issues' },
      );

      expect(conditionResult).toBe(false);
    });

    test('excludes dependabot[bot] actor', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, actor: 'dependabot[bot]' },
      );

      expect(conditionResult).toBe(false);
    });

    test('excludes app/dependabot actor', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, actor: 'app/dependabot' },
      );

      expect(conditionResult).toBe(false);
    });

    test('is skipped inside HiromiShikata/test-repository', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, repository: 'HiromiShikata/test-repository' },
      );

      expect(conditionResult).toBe(false);
    });

    test('job-level condition excludes dependabot[bot] PR author by user.login', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, pullRequestAuthorLogin: 'dependabot[bot]' },
      );

      expect(conditionResult).toBe(false);
    });

    const pullRequestActionCases: {
      action: string;
      runsWhenVariableIsNotTrue: boolean;
    }[] = [
      { action: 'opened', runsWhenVariableIsNotTrue: false },
      { action: 'reopened', runsWhenVariableIsNotTrue: true },
      { action: 'review_requested', runsWhenVariableIsNotTrue: false },
      { action: 'labeled', runsWhenVariableIsNotTrue: false },
      { action: 'edited', runsWhenVariableIsNotTrue: true },
      { action: 'synchronize', runsWhenVariableIsNotTrue: true },
    ];

    const repositoryVariableCases = pullRequestActionCases.flatMap(
      ({ action, runsWhenVariableIsNotTrue }) => [
        {
          name: `pull_request ${action} with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI unset`,
          action,
          pullRequestChecksInRepositoryCi: undefined,
          expectedRun: runsWhenVariableIsNotTrue,
        },
        {
          name: `pull_request ${action} with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI false`,
          action,
          pullRequestChecksInRepositoryCi: 'false',
          expectedRun: runsWhenVariableIsNotTrue,
        },
        {
          name: `pull_request ${action} with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI true`,
          action,
          pullRequestChecksInRepositoryCi: 'true',
          expectedRun: false,
        },
      ],
    );

    test.each(repositoryVariableCases)(
      '$name evaluates the job condition to $expectedRun',
      ({ action, pullRequestChecksInRepositoryCi, expectedRun }) => {
        const conditionResult = evaluateIfConditionForSimulatedEvent(
          checkJobIfCondition,
          {
            ...baseSimulatedEvent,
            action,
            pullRequestChecksInRepositoryCi,
          },
        );

        expect(conditionResult).toBe(expectedRun);
      },
    );
  });


  describe('Check linked issues in pull request description step condition', () => {
    const checkJobIfCondition = extractIfConditionText(
      extractStepBlockText(
        workflowContent,
        '- name: Check linked issues in pull request description',
        '- name:',
      ),
    );
    const baseSimulatedEvent: SimulatedGithubEvent = {
      eventName: 'pull_request',
      issueState: null,
      pullRequestState: 'open',
      action: 'edited',
      repository: 'HiromiShikata/some-repo',
      actor: 'HiromiShikata',
      pullRequestAuthorLogin: 'HiromiShikata',
    };

    test('runs on edited event after implementation changes the PR body', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        baseSimulatedEvent,
      );

      expect(conditionResult).toBe(true);
    });

    test('runs on synchronize event after impl agent pushes commits', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, action: 'synchronize' },
      );

      expect(conditionResult).toBe(true);
    });

    test('runs on reopened event', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, action: 'reopened' },
      );

      expect(conditionResult).toBe(true);
    });

    test('skips opened event so impl agent can edit PR body before check runs', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, action: 'opened' },
      );

      expect(conditionResult).toBe(false);
    });

    test('skips labeled event so impl agent can edit PR body before check runs', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, action: 'labeled' },
      );

      expect(conditionResult).toBe(false);
    });

    test('only runs on pull_request events', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, eventName: 'issues' },
      );

      expect(conditionResult).toBe(false);
    });

    test('excludes dependabot[bot] actor', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, actor: 'dependabot[bot]' },
      );

      expect(conditionResult).toBe(false);
    });

    test('excludes app/dependabot actor', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, actor: 'app/dependabot' },
      );

      expect(conditionResult).toBe(false);
    });

    test('is skipped inside HiromiShikata/test-repository', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, repository: 'HiromiShikata/test-repository' },
      );

      expect(conditionResult).toBe(false);
    });

    test('job-level condition excludes dependabot[bot] PR author by user.login', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, pullRequestAuthorLogin: 'dependabot[bot]' },
      );

      expect(conditionResult).toBe(false);
    });

    const pullRequestActionCases: {
      action: string;
      runsWhenVariableIsNotTrue: boolean;
    }[] = [
      { action: 'opened', runsWhenVariableIsNotTrue: false },
      { action: 'reopened', runsWhenVariableIsNotTrue: true },
      { action: 'review_requested', runsWhenVariableIsNotTrue: false },
      { action: 'labeled', runsWhenVariableIsNotTrue: false },
      { action: 'edited', runsWhenVariableIsNotTrue: true },
      { action: 'synchronize', runsWhenVariableIsNotTrue: true },
    ];

    const repositoryVariableCases = pullRequestActionCases.flatMap(
      ({ action, runsWhenVariableIsNotTrue }) => [
        {
          name: `pull_request ${action} with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI unset`,
          action,
          pullRequestChecksInRepositoryCi: undefined,
          expectedRun: runsWhenVariableIsNotTrue,
        },
        {
          name: `pull_request ${action} with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI false`,
          action,
          pullRequestChecksInRepositoryCi: 'false',
          expectedRun: runsWhenVariableIsNotTrue,
        },
        {
          name: `pull_request ${action} with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI true`,
          action,
          pullRequestChecksInRepositoryCi: 'true',
          expectedRun: false,
        },
      ],
    );

    test.each(repositoryVariableCases)(
      '$name evaluates the job condition to $expectedRun',
      ({ action, pullRequestChecksInRepositoryCi, expectedRun }) => {
        const conditionResult = evaluateIfConditionForSimulatedEvent(
          checkJobIfCondition,
          {
            ...baseSimulatedEvent,
            action,
            pullRequestChecksInRepositoryCi,
          },
        );

        expect(conditionResult).toBe(expectedRun);
      },
    );
  });

  describe('Auto assign PR to owner step condition', () => {
    const autoAssignPullRequestIfCondition = extractIfConditionText(
      extractStepBlockText(
        workflowContent,
        '- name: Auto assign PR to owner',
        '- name:',
      ),
    );
    const cases: {
      name: string;
      action: string;
      actor: string;
      repository: string;
      expected: boolean;
    }[] = [
      {
        name: 'opened by an ordinary actor',
        action: 'opened',
        actor: 'HiromiShikata',
        repository: 'HiromiShikata/some-repo',
        expected: true,
      },
      ...['dependabot[bot]', 'renovate[bot]', 'app/dependabot'].map((actor) => ({
        name: `opened by ${actor}`,
        action: 'opened',
        actor,
        repository: 'HiromiShikata/some-repo',
        expected: false,
      })),
      {
        name: 'opened in the test repository',
        action: 'opened',
        actor: 'HiromiShikata',
        repository: 'HiromiShikata/test-repository',
        expected: false,
      },
      {
        name: 'reopened by an ordinary actor',
        action: 'reopened',
        actor: 'HiromiShikata',
        repository: 'HiromiShikata/some-repo',
        expected: false,
      },
    ];

    test.each(cases)('$name evaluates to $expected', (testCase) => {
      expect(
        evaluateIfConditionForSimulatedEvent(autoAssignPullRequestIfCondition, {
          eventName: 'pull_request',
          issueState: null,
          pullRequestState: 'open',
          action: testCase.action,
          actor: testCase.actor,
          repository: testCase.repository,
        }),
      ).toBe(testCase.expected);
    });
  });

  describe('status revert steps condition', () => {
    const moveToAwaitingWorkspaceStepStart = workflowContent.indexOf(
      '- name: Move issue to',
    );
    const clearNextActionDateStepStart = workflowContent.indexOf(
      '- run: |',
      moveToAwaitingWorkspaceStepStart,
    );
    const autoAssignStepStart = workflowContent.indexOf(
      '- name: Auto assign issue to owner',
      clearNextActionDateStepStart,
    );
    const moveToAwaitingWorkspaceStepBlock = workflowContent.slice(
      moveToAwaitingWorkspaceStepStart,
      clearNextActionDateStepStart,
    );
    const clearNextActionDateStepBlock = workflowContent.slice(
      clearNextActionDateStepStart,
      autoAssignStepStart,
    );
    const moveToAwaitingWorkspaceIfCondition =
      moveToAwaitingWorkspaceStepBlock.slice(
        moveToAwaitingWorkspaceStepBlock.indexOf('if:'),
      );
    const clearNextActionDateIfCondition = clearNextActionDateStepBlock.slice(
      clearNextActionDateStepBlock.indexOf('if:'),
    );

    test('move-to-awaiting-workspace step does not revert status on assigned action', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        moveToAwaitingWorkspaceIfCondition,
        {
          eventName: 'issues',
          issueState: 'open',
          pullRequestState: null,
          action: 'assigned',
        },
      );

      expect(conditionResult).toBe(false);
    });

    test('move-to-awaiting-workspace step does not revert status on unassigned action', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        moveToAwaitingWorkspaceIfCondition,
        {
          eventName: 'issues',
          issueState: 'open',
          pullRequestState: null,
          action: 'unassigned',
        },
      );

      expect(conditionResult).toBe(false);
    });

    test('move-to-awaiting-workspace step still fires on opened action', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        moveToAwaitingWorkspaceIfCondition,
        {
          eventName: 'issues',
          issueState: 'open',
          pullRequestState: null,
          action: 'opened',
        },
      );

      expect(conditionResult).toBe(true);
    });

    test('move-to-awaiting-workspace step still fires on reopened action', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        moveToAwaitingWorkspaceIfCondition,
        {
          eventName: 'issues',
          issueState: 'open',
          pullRequestState: null,
          action: 'reopened',
        },
      );

      expect(conditionResult).toBe(true);
    });

    test('clear-next-action-date step does not revert status on assigned action', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        clearNextActionDateIfCondition,
        {
          eventName: 'issues',
          issueState: 'open',
          pullRequestState: null,
          action: 'assigned',
        },
      );

      expect(conditionResult).toBe(false);
    });

    test('clear-next-action-date step does not revert status on unassigned action', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        clearNextActionDateIfCondition,
        {
          eventName: 'issues',
          issueState: 'open',
          pullRequestState: null,
          action: 'unassigned',
        },
      );

      expect(conditionResult).toBe(false);
    });

    test('clear-next-action-date step still fires on opened action', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        clearNextActionDateIfCondition,
        {
          eventName: 'issues',
          issueState: 'open',
          pullRequestState: null,
          action: 'opened',
        },
      );

      expect(conditionResult).toBe(true);
    });

    test('clear-next-action-date step still fires on reopened action', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        clearNextActionDateIfCondition,
        {
          eventName: 'issues',
          issueState: 'open',
          pullRequestState: null,
          action: 'reopened',
        },
      );

      expect(conditionResult).toBe(true);
    });

    test('clear-next-action-date step no longer fires for a newly opened pull_request event, so clearProjectV2ItemFieldValue is not invoked (issue #664 fix)', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        clearNextActionDateIfCondition,
        {
          eventName: 'pull_request',
          issueState: null,
          pullRequestState: 'open',
          action: 'opened',
        },
      );

      expect(conditionResult).toBe(false);
    });

    test('clear-next-action-date step no longer fires for a reopened pull_request event, so clearProjectV2ItemFieldValue is not invoked (issue #664 fix)', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        clearNextActionDateIfCondition,
        {
          eventName: 'pull_request',
          issueState: null,
          pullRequestState: 'open',
          action: 'reopened',
        },
      );

      expect(conditionResult).toBe(false);
    });

    test('does not exclude hs-bot-gh-app[bot] at umino-job level', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        extractJobIfConditionText(workflowContent, 'umino-job:'),
        {
          eventName: 'issues',
          issueState: 'open',
          pullRequestState: null,
          action: 'opened',
          repository: 'HiromiShikata/some-repo',
          actor: 'hs-bot-gh-app[bot]',
        },
      );

      expect(conditionResult).toBe(true);
    });
  });

  describe('workflow event triggers', () => {
    test('issues and pull_request triggers use the required event types', () => {
      const workflow: unknown = yaml.load(workflowContent);
      if (!isRecord(workflow)) {
        throw new Error('workflow has no event trigger map');
      }
      const eventTriggers = Object.entries(workflow).find(
        ([key]) => key === 'true' || key === 'on',
      )?.[1];
      if (!isRecord(eventTriggers)) {
        throw new Error('workflow has no event trigger map');
      }
      const issues = eventTriggers.issues;
      const pullRequest = eventTriggers.pull_request;
      if (!isRecord(issues) || !isRecord(pullRequest)) {
        throw new Error('issues or pull_request trigger is invalid');
      }
      expect(issues.types).toEqual(['opened', 'reopened', 'labeled']);
      expect(pullRequest.types).toEqual([
        'opened',
        'reopened',
        'edited',
        'synchronize',
      ]);
    });
  });

  describe('runner configuration', () => {
    test('all jobs use ubuntu-slim runner for all repos', () => {
      const output = execSync(
        `python3 -c "import yaml, sys, json; d=yaml.safe_load(sys.stdin); print(json.dumps([j['runs-on'] for j in d['jobs'].values()]))"`,
        { input: workflowContent },
      )
        .toString()
        .trim();
      const runsOnValues: unknown = JSON.parse(output);
      if (!Array.isArray(runsOnValues)) {
        throw new Error(`unexpected output: ${output}`);
      }
      for (const runsOn of runsOnValues) {
        expect(runsOn).toBe('ubuntu-slim');
      }
    });
  });

  describe('move-to-awaiting-workspace step if-condition evaluation for pull_request vs issues events (Step A criterion)', () => {
    const moveToAwaitingWorkspaceIfCondition = extractIfConditionText(
      extractStepBlockText(
        workflowContent,
        '- name: Move issue to',
        '- run: |',
      ),
    );

    test('does not fire for a newly opened pull_request event, so addProjectV2ItemById is not invoked', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        moveToAwaitingWorkspaceIfCondition,
        {
          eventName: 'pull_request',
          issueState: null,
          pullRequestState: 'open',
          action: 'opened',
        },
      );

      expect(conditionResult).toBe(false);
    });

    test('does not fire for a reopened pull_request event, so addProjectV2ItemById is not invoked', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        moveToAwaitingWorkspaceIfCondition,
        {
          eventName: 'pull_request',
          issueState: null,
          pullRequestState: 'open',
          action: 'reopened',
        },
      );

      expect(conditionResult).toBe(false);
    });

    test('still fires for a newly opened issues event', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        moveToAwaitingWorkspaceIfCondition,
        {
          eventName: 'issues',
          issueState: 'open',
          pullRequestState: null,
          action: 'opened',
        },
      );

      expect(conditionResult).toBe(true);
    });

    test('still fires for a reopened issues event', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        moveToAwaitingWorkspaceIfCondition,
        {
          eventName: 'issues',
          issueState: 'open',
          pullRequestState: null,
          action: 'reopened',
        },
      );

      expect(conditionResult).toBe(true);
    });
  });

  describe('move-to-awaiting-workspace step invocation wiring', () => {
    const scriptsTypescriptDir = path.join(__dirname, '..');

    const extractAddProjectBoardItemCommand = (): string => {
      const lines = workflowContent.split('\n');
      const stepLineIndex = lines.findIndex((line) =>
        line.includes('- name: Move issue to'),
      );
      const runLineIndex = lines.findIndex(
        (line, index) => index > stepLineIndex && line.trim() === 'run: |',
      );
      if (stepLineIndex === -1 || runLineIndex === -1) {
        throw new Error(
          'Could not find run block in the Move issue to... step',
        );
      }
      const bodyIndent = lines[runLineIndex].indexOf('run:') + 2;
      const bodyLines: string[] = [];
      for (let index = runLineIndex + 1; index < lines.length; index += 1) {
        const line = lines[index];
        if (line.trim() !== '' && !line.startsWith(' '.repeat(bodyIndent))) {
          break;
        }
        bodyLines.push(line.trim());
      }
      const commandSegments = bodyLines
        .flatMap((line) => line.split('&&'))
        .map((segment) => segment.trim())
        .filter((segment) => segment !== '');
      const invokeCommand = commandSegments.find((segment) =>
        segment.includes('add-project-board-item.ts'),
      );
      if (!invokeCommand) {
        throw new Error(
          'Could not find add-project-board-item.ts invocation in the Move issue to... step run block',
        );
      }
      return invokeCommand;
    };

    test('the run block resolves and invokes add-project-board-item.ts, reaching its own env validation rather than failing to resolve the script', () => {
      const command = extractAddProjectBoardItemCommand();
      const result = spawnSync(
        'bash',
        ['--noprofile', '--norc', '-c', command],
        {
          encoding: 'utf8',
          cwd: scriptsTypescriptDir,
          env: {
            PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
            HOME: process.env.HOME ?? '/root',
          },
        },
      );

      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain('ERR_MODULE_NOT_FOUND');
      expect(result.stderr).toContain(
        'GH_TOKEN environment variable is not set',
      );
    });
  });

  describe('clear-next-action-date step behaviour', () => {
    test('routes to pullRequest entity type and uses PR_NUMBER on pull_request event', () => {
      const result = runClearNextActionDateStep(
        workflowContent,
        'pull_request',
        '42',
        '',
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      expect(result.firstQueryData).toContain('pullRequest');
      expect(result.firstQueryData).toContain('42');
    });

    test('routes to issue entity type and uses ISSUE_NUMBER on issues event', () => {
      const result = runClearNextActionDateStep(
        workflowContent,
        'issues',
        '',
        '99',
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      expect(result.firstQueryData).not.toContain('pullRequest');
      expect(result.firstQueryData).toContain('99');
    });

    test('sends no GraphQL request when the selected board has no clear field', () => {
      const result = runClearNextActionDateStep(
        workflowContent,
        'issues',
        '',
        '99',
        '',
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      expect(result.firstQueryData).toBe('');
    });
  });

  describe('project board selection step', () => {
    const repositoryRoot = path.join(__dirname, '../../..');

    const extractSelectionStepRunBody = (): string => {
      const lines = workflowContent.split('\n');
      const stepLineIndex = lines.findIndex((line) =>
        line.includes('- name: Select project board'),
      );
      const runLineIndex = lines.findIndex(
        (line, index) => index > stepLineIndex && line.trim() === 'run: |',
      );
      if (stepLineIndex === -1 || runLineIndex === -1) {
        throw new Error(
          'Could not find run block in the Select project board step',
        );
      }
      const bodyIndent = lines[runLineIndex].indexOf('run:') + 2;
      const bodyLines: string[] = [];
      for (let index = runLineIndex + 1; index < lines.length; index += 1) {
        const line = lines[index];
        if (line.trim() !== '' && !line.startsWith(' '.repeat(bodyIndent))) {
          break;
        }
        bodyLines.push(line.slice(bodyIndent));
      }
      return bodyLines.join('\n');
    };

    test('writes the board selected by the repository variables to GITHUB_OUTPUT by executing the step run block', () => {
      const cases: {
        name: string;
        variables: Record<string, string>;
        projectV2Id: string;
      }[] = [
        {
          name: 'no board variables',
          variables: {},
          projectV2Id: 'PVT_kwHOAGJHa84AFWnr',
        },
        {
          name: 'board variables set',
          variables: {
            REPOSITORY_VARIABLE_PROJECT_V2_ID: 'PVT_fixtureProjectId',
            REPOSITORY_VARIABLE_PROJECT_STATUS_FIELD_ID:
              'PVTSSF_fixtureStatusFieldId',
            REPOSITORY_VARIABLE_PROJECT_AWAITING_WORKSPACE_OPTION_ID:
              'fixtureOptionId',
          },
          projectV2Id: 'PVT_fixtureProjectId',
        },
      ];
      const selectionStepRunBody = extractSelectionStepRunBody();
      const sandbox = fs.mkdtempSync(
        path.join(os.tmpdir(), 'project-board-selection-step-'),
      );
      try {
        for (const testCase of cases) {
          const outputPath = path.join(
            sandbox,
            testCase.name.replace(/ /g, '_'),
          );
          fs.writeFileSync(outputPath, '');
          const result = spawnSync(
            'bash',
            ['--noprofile', '--norc', '-c', selectionStepRunBody],
            {
              encoding: 'utf8',
              cwd: repositoryRoot,
              env: {
                PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
                HOME: process.env.HOME ?? '/root',
                GITHUB_OUTPUT: outputPath,
                ...testCase.variables,
              },
            },
          );
          expect(result.stderr).toBe('');
          expect(result.status).toBe(0);
          expect(fs.readFileSync(outputPath, 'utf8').split('\n')).toContain(
            `PROJECT_V2_ID=${testCase.projectV2Id}`,
          );
        }
      } finally {
        fs.rmSync(sandbox, { recursive: true, force: true });
      }
    });
  });
});
