import { spawnSync } from 'child_process';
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
FAIL_FLAG=0
for ARG in "$@"; do
  case "$ARG" in
    -f|--fail|--fail-with-body)
      FAIL_FLAG=1
      ;;
  esac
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
  if [ "$STUB_CLEAR_HTTP_FAIL" = "1" ]; then
    printf '%s\n' '<html>502 Bad Gateway</html>'
    if [ "$FAIL_FLAG" = "1" ]; then
      exit 22
    fi
    exit 0
  fi
  if [ "$STUB_CLEAR_NO_DATA" = "1" ]; then
    echo '{"message":"unexpected response without data"}'
    exit 0
  fi
  echo '{"data":{"clearProjectV2ItemFieldValue":{"clientMutationId":null}}}'
else
  if [ "$STUB_QUERY_GRAPHQL_ERROR" = "1" ]; then
    echo '{"errors":[{"message":"stub query error"}]}'
    exit 0
  fi
  if echo "$DATA_ARG" | grep -q "pullRequest"; then
    ENTITY=pullRequest
  else
    ENTITY=issue
  fi
  OTHER_BOARD_ITEM='{"id":"PVTI_otherBoardItem","project":{"id":"PVT_otherProjectId"}}'
  SELECTED_BOARD_ITEM='{"id":"PVTI_stubItemId","project":{"id":"PVT_stubProjectId"}}'
  if [ "$STUB_NO_BOARD_ITEM" = "1" ]; then
    NODES="[$OTHER_BOARD_ITEM]"
    HAS_NEXT_PAGE=false
    END_CURSOR=null
  elif [ "$STUB_PAGINATED" = "1" ]; then
    if echo "$DATA_ARG" | grep -q '"cursor":"CURSOR_1"'; then
      NODES="[$SELECTED_BOARD_ITEM]"
      HAS_NEXT_PAGE=false
      END_CURSOR=null
    else
      NODES="[$OTHER_BOARD_ITEM]"
      HAS_NEXT_PAGE=true
      END_CURSOR='"CURSOR_1"'
    fi
  else
    NODES="[$OTHER_BOARD_ITEM,$SELECTED_BOARD_ITEM]"
    HAS_NEXT_PAGE=false
    END_CURSOR=null
  fi
  printf '{"data":{"repository":{"%s":{"projectItems":{"pageInfo":{"hasNextPage":%s,"endCursor":%s},"nodes":%s}}}}}\n' "$ENTITY" "$HAS_NEXT_PAGE" "$END_CURSOR" "$NODES"
fi
`;

const runClearNextActionDateStep = (
  workflowContent: string,
  eventName: string,
  prNumber: string,
  issueNumber: string,
  clearFieldId = 'PVTF_stubFieldId',
  stubEnvironment: Record<string, string> = {},
): {
  exitCode: number | null;
  stderr: string;
  firstQueryData: string;
  requests: string[];
} => {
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
        ...stubEnvironment,
      },
    });
    const requestCount = fs.existsSync(path.join(curlDataDir, 'count'))
      ? Number(fs.readFileSync(path.join(curlDataDir, 'count'), 'utf8'))
      : 0;
    const requests = Array.from({ length: requestCount }, (_unused, index) =>
      fs.readFileSync(path.join(curlDataDir, String(index + 1)), 'utf8'),
    );
    return {
      exitCode: result.status,
      stderr: result.stderr,
      firstQueryData: requests[0] ?? '',
      requests,
    };
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
};

type SimulatedGithubEvent = {
  eventName: string;
  issueState: string | null;
  liveIssueState?: string | null;
  pullRequestState: string | null;
  action: string;
  repository?: string;
  actor?: string;
  pullRequestAuthorLogin?: string | null;
  pullRequestHeadRepository?: string;
  pullRequestChecksInRepositoryCi?: string;
  boardAutoAddVariable?: string;
  issueAuthorType?: string;
  issueAuthorAssociation?: string;
  repositoryPrivate?: boolean;
  issueAssigneeLogins?: string[];
  titleChanged?: boolean;
  baseChanged?: boolean;
};

const substituteGithubEventIdentifiers = (
  expressionText: string,
  event: SimulatedGithubEvent,
): string =>
  expressionText
    .replace(/github\.event_name/g, JSON.stringify(event.eventName))
    .replace(
      /github\.event\.changes\.title/g,
      JSON.stringify(event.titleChanged ?? false),
    )
    .replace(
      /github\.event\.changes\.base/g,
      JSON.stringify(event.baseChanged ?? false),
    )
    .replace(/github\.event\.issue\.state/g, JSON.stringify(event.issueState))
    .replace(
      /steps\.live-issue-state\.outputs\.state/g,
      JSON.stringify(
        event.liveIssueState === undefined
          ? event.issueState
          : event.liveIssueState,
      ),
    )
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
      /github\.event\.pull_request\.head\.repo\.full_name/g,
      JSON.stringify(event.pullRequestHeadRepository ?? event.repository),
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
    .replace(
      /vars\.BOARD_AUTO_ADD/g,
      event.boardAutoAddVariable === undefined
        ? JSON.stringify('')
        : JSON.stringify(event.boardAutoAddVariable),
    )
    .replace(
      /github\.event\.issue\.user\.type/g,
      event.issueAuthorType === undefined
        ? JSON.stringify('')
        : JSON.stringify(event.issueAuthorType),
    )
    .replace(
      /github\.event\.repository\.private/g,
      JSON.stringify(event.repositoryPrivate ?? true),
    )
    .replace(
      /github\.event\.issue\.author_association/g,
      JSON.stringify(event.issueAuthorAssociation ?? 'OWNER'),
    )
    .replace(
      /github\.event\.issue\.assignees\.\*\.login/g,
      JSON.stringify(event.issueAssigneeLogins ?? []),
    )
    .replace(/contains\((\[[^\]]*\]), ('[^']*')\)/g, '$1.includes($2)')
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
  const expressionText = ifConditionText;
  const substitutedExpressionText = substituteGithubEventIdentifiers(
    expressionText,
    event,
  );
  return evaluateSubstitutedBooleanExpression(substitutedExpressionText);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isUnknownArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

const extractParsedWorkflowIfExpressionText = (
  workflowContent: string,
  target:
    | { kind: 'job'; name: string }
    | { kind: 'step'; name: string }
    | {
        kind: 'step';
        runIncludes: string;
      },
): string => {
  const workflow: unknown = yaml.load(workflowContent);
  if (!isRecord(workflow) || !isRecord(workflow.jobs)) {
    throw new Error('workflow has no jobs map');
  }
  const jobs: Record<string, unknown> = workflow.jobs;
  const targetRecord =
    target.kind === 'job'
      ? jobs[target.name]
      : (() => {
          const uminoJob = jobs['umino-job'];
          if (!isRecord(uminoJob) || !isUnknownArray(uminoJob.steps)) {
            throw new Error('umino-job has no steps list');
          }
          return uminoJob.steps.find((candidate) => {
            if (!isRecord(candidate)) return false;
            if ('name' in target) return candidate.name === target.name;
            return (
              typeof candidate.run === 'string' &&
              candidate.run.includes(target.runIncludes)
            );
          });
        })();
  if (!isRecord(targetRecord) || typeof targetRecord.if !== 'string') {
    throw new Error('workflow if expression was not found');
  }
  return targetRecord.if;
};

const extractParsedWorkflowStep = (
  workflowContent: string,
  id: string,
): Record<string, unknown> => {
  const workflow: unknown = yaml.load(workflowContent);
  if (!isRecord(workflow) || !isRecord(workflow.jobs)) {
    throw new Error('workflow has no jobs map');
  }
  const uminoJob = workflow.jobs['umino-job'];
  if (!isRecord(uminoJob) || !isUnknownArray(uminoJob.steps)) {
    throw new Error('umino-job has no steps list');
  }
  const step = uminoJob.steps.find(
    (candidate) => isRecord(candidate) && candidate.id === id,
  );
  if (!isRecord(step)) {
    throw new Error(`workflow step ${id} was not found`);
  }
  return step;
};

describe('umino-project.yml workflow', () => {
  const workflowContent = fs.readFileSync(
    path.join(__dirname, '../../../.github/workflows/umino-project.yml'),
    'utf8',
  );

  describe('umino-job condition', () => {
    const uminoJobIfCondition = extractParsedWorkflowIfExpressionText(
      workflowContent,
      { kind: 'job', name: 'umino-job' },
    );
    const baseSimulatedEvent: SimulatedGithubEvent = {
      eventName: 'issues',
      issueState: 'open',
      pullRequestState: null,
      action: 'opened',
      repository: 'HiromiShikata/some-repo',
      actor: 'HiromiShikata',
      issueAuthorType: 'User',
      repositoryPrivate: true,
      issueAuthorAssociation: 'OWNER',
    };

    test('runs for a normal actor in a normal repository', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        uminoJobIfCondition,
        baseSimulatedEvent,
      );

      expect(conditionResult).toBe(true);
    });

    test.each([
      {
        caseName:
          'BOARD_AUTO_ADD true, opened issue, human author, no assignee',
        event: {
          ...baseSimulatedEvent,
          boardAutoAddVariable: 'true',
          issueAssigneeLogins: [],
        },
        expected: false,
      },
      {
        caseName:
          'BOARD_AUTO_ADD true, opened issue, human author, owner assigned',
        event: {
          ...baseSimulatedEvent,
          boardAutoAddVariable: 'true',
          issueAssigneeLogins: ['HiromiShikata'],
        },
        expected: false,
      },
      {
        caseName: 'BOARD_AUTO_ADD true, opened issue, Bot author',
        event: {
          ...baseSimulatedEvent,
          boardAutoAddVariable: 'true',
          issueAuthorType: 'Bot',
          issueAssigneeLogins: [],
        },
        expected: true,
      },
      {
        caseName: 'BOARD_AUTO_ADD unset, opened issue, human author',
        event: {
          ...baseSimulatedEvent,
          boardAutoAddVariable: undefined,
          issueAssigneeLogins: [],
        },
        expected: true,
      },
      {
        caseName: 'BOARD_AUTO_ADD true, reopened issue, human author',
        event: {
          ...baseSimulatedEvent,
          action: 'reopened',
          boardAutoAddVariable: 'true',
          issueAssigneeLogins: [],
        },
        expected: true,
      },
      {
        caseName:
          'pull request opened with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI unset',
        event: {
          ...baseSimulatedEvent,
          eventName: 'pull_request',
          issueState: null,
          pullRequestState: 'open',
          pullRequestChecksInRepositoryCi: undefined,
        },
        expected: true,
      },
      {
        caseName:
          'pull request opened with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI true',
        event: {
          ...baseSimulatedEvent,
          eventName: 'pull_request',
          issueState: null,
          pullRequestState: 'open',
          pullRequestChecksInRepositoryCi: 'true',
        },
        expected: false,
      },
    ])('evaluates $caseName to $expected', ({ event, expected }) => {
      expect(
        evaluateIfConditionForSimulatedEvent(uminoJobIfCondition, event),
      ).toBe(expected);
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
        name: 'skips a pull request edited event',
        eventName: 'pull_request',
        action: 'edited',
        expected: false,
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

    test('runs for issue opened/reopened and pull request opened, reopened, and synchronize events only', () => {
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
      ['edited', 'HiromiShikata', 'HiromiShikata/some-repo', false],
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

    test('keeps issue assignment enabled while board steps are skipped for board auto-add', () => {
      const boardStepNames = [
        'Select project board',
        'Fetch add-project-board-item script',
        'Install add-project-board-item dependencies',
        'Move issue to ${{ env.awaiting_workspace }}',
      ];
      const event = {
        ...baseSimulatedEvent,
        boardAutoAddVariable: 'true',
        issueAuthorType: 'User',
      };
      for (const name of boardStepNames) {
        expect(
          evaluateIfConditionForSimulatedEvent(
            extractParsedWorkflowIfExpressionText(workflowContent, {
              kind: 'step',
              name,
            }),
            event,
          ),
        ).toBe(false);
      }
      expect(
        evaluateIfConditionForSimulatedEvent(
          extractParsedWorkflowIfExpressionText(workflowContent, {
            kind: 'step',
            name: 'Auto assign issue to owner',
          }),
          event,
        ),
      ).toBe(true);
    });
  });

  describe('Generate hs-bot-gh-ap installation token step condition', () => {
    const appTokenIfCondition = extractParsedWorkflowIfExpressionText(
      workflowContent,
      { kind: 'step', name: 'Generate hs-bot-gh-ap installation token' },
    );
    const eventCases: {
      name: string;
      eventName: string;
      action: string;
      actor: string;
      repository?: string;
      pullRequestHeadRepository?: string;
      expected: boolean;
    }[] = [
      {
        name: 'issues event by an ordinary actor',
        eventName: 'issues',
        action: 'opened',
        actor: 'HiromiShikata',
        expected: true,
      },
      {
        name: 'pull_request event by an ordinary actor',
        eventName: 'pull_request',
        action: 'opened',
        actor: 'HiromiShikata',
        repository: 'HiromiShikata/some-repo',
        pullRequestHeadRepository: 'HiromiShikata/some-repo',
        expected: true,
      },
      {
        name: 'pull_request event from a fork by an ordinary actor',
        eventName: 'pull_request',
        action: 'opened',
        actor: 'HiromiShikata',
        repository: 'HiromiShikata/some-repo',
        pullRequestHeadRepository: 'OtherOwner/some-repo',
        expected: false,
      },
      ...['dependabot[bot]', 'renovate[bot]', 'app/dependabot'].map(
        (actor) => ({
          name: `pull_request event by ${actor}`,
          eventName: 'pull_request',
          action: 'opened',
          actor,
          repository: 'HiromiShikata/some-repo',
          pullRequestHeadRepository: 'HiromiShikata/some-repo',
          expected: false,
        }),
      ),
    ];

    test.each(eventCases)('$name evaluates to $expected', (eventCase) => {
      expect(
        evaluateIfConditionForSimulatedEvent(appTokenIfCondition, {
          eventName: eventCase.eventName,
          issueState: eventCase.eventName === 'issues' ? 'open' : null,
          pullRequestState:
            eventCase.eventName === 'pull_request' ? 'open' : null,
          action: eventCase.action,
          actor: eventCase.actor,
          repository: eventCase.repository,
          pullRequestHeadRepository: eventCase.pullRequestHeadRepository,
        }),
      ).toBe(eventCase.expected);
    });
  });

  test('does not declare the removed linked-issues check job and declares umino-job', () => {
    const workflow: unknown = yaml.load(workflowContent);
    expect(isRecord(workflow) && isRecord(workflow.jobs)).toBe(true);
    if (!isRecord(workflow) || !isRecord(workflow.jobs)) return;
    expect(workflow.jobs.check_pull_requests_to_link_issues).toBeUndefined();
    expect(workflow.jobs['umino-job']).toBeDefined();
  });

  describe('Fail when a pull request check failed step condition', () => {
    const pullRequestCheckGateIfCondition =
      extractParsedWorkflowIfExpressionText(workflowContent, {
        kind: 'step',
        name: 'Fail when a pull request check failed',
      });
    const baseSimulatedEvent: SimulatedGithubEvent = {
      eventName: 'pull_request',
      issueState: null,
      pullRequestState: 'open',
      action: 'synchronize',
      repository: 'HiromiShikata/some-repo',
      actor: 'HiromiShikata',
      pullRequestAuthorLogin: 'HiromiShikata',
    };

    test('runs for a pull_request event when repository CI variable is unset', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        pullRequestCheckGateIfCondition,
        { ...baseSimulatedEvent, pullRequestChecksInRepositoryCi: undefined },
      );

      expect(conditionResult).toBe(true);
    });

    test('skips for a pull_request event when repository CI variable is true', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        pullRequestCheckGateIfCondition,
        { ...baseSimulatedEvent, pullRequestChecksInRepositoryCi: 'true' },
      );

      expect(conditionResult).toBe(false);
    });

    test('skips for an issues event', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        pullRequestCheckGateIfCondition,
        { ...baseSimulatedEvent, eventName: 'issues' },
      );

      expect(conditionResult).toBe(false);
    });
  });

  describe('gitleaks step conditions', () => {
    const gitleaksStepNames = [
      'Download and verify gitleaks binary',
      'Run gitleaks on PR commits',
    ];
    const pullRequestActions = ['opened', 'reopened', 'edited', 'synchronize'];

    test.each(
      gitleaksStepNames.flatMap((stepName) =>
        pullRequestActions.flatMap((action) =>
          [undefined, 'false'].map((pullRequestChecksInRepositoryCi) => ({
            stepName,
            action,
            pullRequestChecksInRepositoryCi,
          })),
        ),
      ),
    )(
      '$stepName runs on pull_request $action when repository CI variable is $pullRequestChecksInRepositoryCi',
      ({ stepName, action, pullRequestChecksInRepositoryCi }) => {
        const condition = extractParsedWorkflowIfExpressionText(
          workflowContent,
          {
            kind: 'step',
            name: stepName,
          },
        );

        expect(
          evaluateIfConditionForSimulatedEvent(condition, {
            eventName: 'pull_request',
            issueState: null,
            pullRequestState: 'open',
            action,
            repository: 'HiromiShikata/some-repo',
            actor: 'HiromiShikata',
            pullRequestAuthorLogin: 'HiromiShikata',
            pullRequestChecksInRepositoryCi,
          }),
        ).toBe(true);
      },
    );

    test.each(gitleaksStepNames)(
      '%s skips when repository CI variable is true',
      (stepName) => {
        const condition = extractParsedWorkflowIfExpressionText(
          workflowContent,
          {
            kind: 'step',
            name: stepName,
          },
        );

        expect(
          evaluateIfConditionForSimulatedEvent(condition, {
            eventName: 'pull_request',
            issueState: null,
            pullRequestState: 'open',
            action: 'edited',
            repository: 'HiromiShikata/some-repo',
            actor: 'HiromiShikata',
            pullRequestAuthorLogin: 'HiromiShikata',
            pullRequestChecksInRepositoryCi: 'true',
          }),
        ).toBe(false);
      },
    );
  });

  describe('Check linked issues in pull request description step condition', () => {
    const checkJobIfCondition = extractParsedWorkflowIfExpressionText(
      workflowContent,
      { kind: 'step', name: 'Check linked issues in pull request description' },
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

    const linkedIssuesStepIds = [
      'linked-issues-app-token',
      'linked-issues-checkout',
      'linked-issues',
    ];

    test('every event that runs the linked-issues check also runs the commit-lint Node step, which provides the Node the check uses', () => {
      const linkedIssuesCondition = String(
        extractParsedWorkflowStep(workflowContent, 'linked-issues').if,
      );
      const commitLintNodeCondition = String(
        extractParsedWorkflowStep(workflowContent, 'commit-lint-node').if,
      );
      const simulatedEvents: SimulatedGithubEvent[] = [];
      for (const action of ['opened', 'edited', 'synchronize', 'reopened']) {
        for (const pullRequestChecksInRepositoryCi of [
          undefined,
          'true',
          'false',
        ]) {
          for (const actor of ['HiromiShikata', 'dependabot[bot]']) {
            simulatedEvents.push({
              ...baseSimulatedEvent,
              action,
              actor,
              pullRequestHeadRepository: 'HiromiShikata/some-repo',
              pullRequestChecksInRepositoryCi,
            });
          }
        }
      }
      const eventsRunningLinkedIssues = simulatedEvents.filter(
        (simulatedEvent) =>
          evaluateIfConditionForSimulatedEvent(
            linkedIssuesCondition,
            simulatedEvent,
          ),
      );

      expect(eventsRunningLinkedIssues.length).toBeGreaterThan(0);
      for (const simulatedEvent of eventsRunningLinkedIssues) {
        expect(
          evaluateIfConditionForSimulatedEvent(
            commitLintNodeCondition,
            simulatedEvent,
          ),
        ).toBe(true);
      }
    });

    test.each(linkedIssuesStepIds)('%s skips fork pull requests', (stepId) => {
      const stepCondition = String(
        extractParsedWorkflowStep(workflowContent, stepId).if,
      );
      expect(
        evaluateIfConditionForSimulatedEvent(stepCondition, {
          ...baseSimulatedEvent,
          pullRequestHeadRepository: 'ForkOwner/some-repo',
        }),
      ).toBe(false);
    });

    test.each([
      ['edited', false],
      ['opened', true],
      ['synchronize', true],
      ['reopened', true],
    ])(
      'linked-issues steps evaluate correctly for same-repository %s pull requests',
      (action, expected) => {
        for (const stepId of linkedIssuesStepIds) {
          const stepCondition = String(
            extractParsedWorkflowStep(workflowContent, stepId).if,
          );
          expect(
            evaluateIfConditionForSimulatedEvent(stepCondition, {
              ...baseSimulatedEvent,
              action,
              pullRequestHeadRepository: 'HiromiShikata/some-repo',
            }),
          ).toBe(expected);
        }
      },
    );

    test('skips on edited event after a body-only change', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        baseSimulatedEvent,
      );

      expect(conditionResult).toBe(false);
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

    test('runs on opened event so a pull request without a linked issue cannot pass unchecked', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, action: 'opened' },
      );

      expect(conditionResult).toBe(true);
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

    test('excludes renovate[bot] actor', () => {
      const conditionResult = evaluateIfConditionForSimulatedEvent(
        checkJobIfCondition,
        { ...baseSimulatedEvent, actor: 'renovate[bot]' },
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
      { action: 'opened', runsWhenVariableIsNotTrue: true },
      { action: 'reopened', runsWhenVariableIsNotTrue: true },
      { action: 'review_requested', runsWhenVariableIsNotTrue: false },
      { action: 'labeled', runsWhenVariableIsNotTrue: false },
      { action: 'edited', runsWhenVariableIsNotTrue: false },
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

  describe('Auto assign PR to owner step removal', () => {
    test('umino-job has no step assigning pull requests to the owner, and keeps the issue assign step', () => {
      const workflow: unknown = yaml.load(workflowContent);
      expect(isRecord(workflow) && isRecord(workflow.jobs)).toBe(true);
      if (!isRecord(workflow) || !isRecord(workflow.jobs)) return;
      const uminoJob = workflow.jobs['umino-job'];
      expect(isRecord(uminoJob) && isUnknownArray(uminoJob.steps)).toBe(true);
      if (!isRecord(uminoJob) || !isUnknownArray(uminoJob.steps)) return;
      const stepNames = uminoJob.steps
        .filter(isRecord)
        .map((step) => step.name);
      expect(stepNames).not.toContain('Auto assign PR to owner');
      expect(stepNames).toContain('Auto assign issue to owner');
    });
  });

  describe('status revert steps condition', () => {
    const moveToAwaitingWorkspaceIfCondition =
      extractParsedWorkflowIfExpressionText(workflowContent, {
        kind: 'step',
        name: 'Move issue to ${{ env.awaiting_workspace }}',
      });
    const clearNextActionDateIfCondition =
      extractParsedWorkflowIfExpressionText(workflowContent, {
        kind: 'step',
        runIncludes: 'CLEAR_FIELD_ID',
      });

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
        extractParsedWorkflowIfExpressionText(workflowContent, {
          kind: 'job',
          name: 'umino-job',
        }),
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

  describe('move-to-awaiting-workspace step if-condition evaluation for pull_request vs issues events (Step A criterion)', () => {
    const moveToAwaitingWorkspaceIfCondition =
      extractParsedWorkflowIfExpressionText(workflowContent, {
        kind: 'step',
        name: 'Move issue to ${{ env.awaiting_workspace }}',
      });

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

    test('clears the field of the item on the selected board when another board lists first', () => {
      const result = runClearNextActionDateStep(
        workflowContent,
        'issues',
        '',
        '99',
      );
      expect(result.exitCode).toBe(0);
      const clearRequest = result.requests[result.requests.length - 1];
      expect(clearRequest).toContain('clearProjectV2ItemFieldValue');
      expect(clearRequest).toContain('PVTI_stubItemId');
      expect(clearRequest).not.toContain('PVTI_otherBoardItem');
    });

    test('finds the selected board item on a later page of project items', () => {
      const result = runClearNextActionDateStep(
        workflowContent,
        'issues',
        '',
        '99',
        'PVTF_stubFieldId',
        { STUB_PAGINATED: '1' },
      );
      expect(result.exitCode).toBe(0);
      expect(result.requests).toHaveLength(3);
      expect(result.requests[0]).not.toContain('CURSOR_1');
      expect(result.requests[1]).toContain('CURSOR_1');
      expect(result.requests[2]).toContain('PVTI_stubItemId');
    });

    test('fails without clearing when the selected board has no item for the issue', () => {
      const result = runClearNextActionDateStep(
        workflowContent,
        'issues',
        '',
        '99',
        'PVTF_stubFieldId',
        { STUB_NO_BOARD_ITEM: '1' },
      );
      expect(result.exitCode).not.toBe(0);
      expect(result.requests).toHaveLength(1);
    });

    test('fails when the project items query returns GraphQL errors', () => {
      const result = runClearNextActionDateStep(
        workflowContent,
        'issues',
        '',
        '99',
        'PVTF_stubFieldId',
        { STUB_QUERY_GRAPHQL_ERROR: '1' },
      );
      expect(result.exitCode).not.toBe(0);
      expect(result.requests).toHaveLength(1);
    });

    test('fails when the clear response carries no data', () => {
      const result = runClearNextActionDateStep(
        workflowContent,
        'issues',
        '',
        '99',
        'PVTF_stubFieldId',
        { STUB_CLEAR_NO_DATA: '1' },
      );
      expect(result.exitCode).not.toBe(0);
    });

    test('fails when the clear request returns an HTTP error status', () => {
      const result = runClearNextActionDateStep(
        workflowContent,
        'issues',
        '',
        '99',
        'PVTF_stubFieldId',
        { STUB_CLEAR_HTTP_FAIL: '1' },
      );
      expect(result.exitCode).not.toBe(0);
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

describe('umino-project.yml umino-job condition remains enabled with BOARD_AUTO_ADD', () => {
  const uminoJobIfCondition = extractParsedWorkflowIfExpressionText(
    fs.readFileSync(
      path.join(__dirname, '../../../.github/workflows/umino-project.yml'),
      'utf8',
    ),
    { kind: 'job', name: 'umino-job' },
  );
  const humanIssueEvent: SimulatedGithubEvent = {
    eventName: 'issues',
    issueState: 'open',
    pullRequestState: null,
    action: 'opened',
    repository: 'HiromiShikata/some-repo',
    actor: 'HiromiShikata',
    issueAuthorType: 'User',
  };

  test.each([
    {
      caseName:
        'human-created issue opened in a repository whose board auto-adds issues',
      event: { ...humanIssueEvent, boardAutoAddVariable: 'true' },
      expected: false,
    },
    {
      caseName:
        'bot-created issue opened in a repository whose board auto-adds issues',
      event: {
        ...humanIssueEvent,
        actor: 'github-actions[bot]',
        issueAuthorType: 'Bot',
        boardAutoAddVariable: 'true',
      },
      expected: true,
    },
    {
      caseName:
        'human-created issue reopened in a repository whose board auto-adds issues',
      event: {
        ...humanIssueEvent,
        action: 'reopened',
        boardAutoAddVariable: 'true',
      },
      expected: true,
    },
    {
      caseName:
        'human-created issue opened in a repository without the variable',
      event: humanIssueEvent,
      expected: true,
    },
    {
      caseName: 'human-created issue opened when the variable is false',
      event: { ...humanIssueEvent, boardAutoAddVariable: 'false' },
      expected: true,
    },
    {
      caseName:
        'pull request opened in a repository whose board auto-adds issues',
      event: {
        ...humanIssueEvent,
        eventName: 'pull_request',
        issueState: null,
        pullRequestState: 'open',
        boardAutoAddVariable: 'true',
      },
      expected: true,
    },
    {
      caseName: 'labeled issue event in a repository without the variable',
      event: { ...humanIssueEvent, action: 'labeled' },
      expected: false,
    },
  ])(
    'returns $expected for $caseName',
    ({
      event,
      expected,
    }: {
      event: SimulatedGithubEvent;
      expected: boolean;
    }) => {
      expect(
        evaluateIfConditionForSimulatedEvent(uminoJobIfCondition, event),
      ).toBe(expected);
    },
  );
});

describe('umino-project.yml umino-job skips issues from outside users in public repositories', () => {
  const uminoJobIfCondition = extractParsedWorkflowIfExpressionText(
    fs.readFileSync(
      path.join(__dirname, '../../../.github/workflows/umino-project.yml'),
      'utf8',
    ),
    { kind: 'job', name: 'umino-job' },
  );
  const publicOutsideIssueEvent: SimulatedGithubEvent = {
    eventName: 'issues',
    issueState: 'open',
    pullRequestState: null,
    action: 'opened',
    repository: 'HiromiShikata/some-public-repo',
    actor: 'outside-user',
    issueAuthorType: 'User',
    issueAuthorAssociation: 'NONE',
    repositoryPrivate: false,
    issueAssigneeLogins: [],
  };

  test.each([
    {
      caseName: 'public repository, opened issue by outside user (NONE)',
      event: publicOutsideIssueEvent,
      expected: false,
    },
    {
      caseName: 'public repository, reopened issue by outside user (NONE)',
      event: { ...publicOutsideIssueEvent, action: 'reopened' },
      expected: false,
    },
    {
      caseName: 'public repository, opened issue by CONTRIBUTOR',
      event: {
        ...publicOutsideIssueEvent,
        issueAuthorAssociation: 'CONTRIBUTOR',
      },
      expected: false,
    },
    {
      caseName: 'public repository, opened issue by FIRST_TIME_CONTRIBUTOR',
      event: {
        ...publicOutsideIssueEvent,
        issueAuthorAssociation: 'FIRST_TIME_CONTRIBUTOR',
      },
      expected: false,
    },
    {
      caseName: 'public repository, opened issue by repository owner (OWNER)',
      event: { ...publicOutsideIssueEvent, issueAuthorAssociation: 'OWNER' },
      expected: true,
    },
    {
      caseName:
        'public repository, opened issue by collaborator (COLLABORATOR)',
      event: {
        ...publicOutsideIssueEvent,
        issueAuthorAssociation: 'COLLABORATOR',
      },
      expected: true,
    },
    {
      caseName: 'public repository, opened issue by Bot',
      event: { ...publicOutsideIssueEvent, issueAuthorType: 'Bot' },
      expected: true,
    },
    {
      caseName: 'public repository, reopened issue by collaborator',
      event: {
        ...publicOutsideIssueEvent,
        action: 'reopened',
        issueAuthorAssociation: 'COLLABORATOR',
      },
      expected: true,
    },
    {
      caseName: 'private repository, opened issue by outside user (NONE)',
      event: { ...publicOutsideIssueEvent, repositoryPrivate: true },
      expected: true,
    },
    {
      caseName: 'private repository, reopened issue by outside user (NONE)',
      event: {
        ...publicOutsideIssueEvent,
        repositoryPrivate: true,
        action: 'reopened',
      },
      expected: true,
    },
    {
      caseName: 'public repository, pull request opened by outside user',
      event: {
        ...publicOutsideIssueEvent,
        eventName: 'pull_request',
        issueState: null,
        pullRequestState: 'open',
        pullRequestChecksInRepositoryCi: undefined,
      },
      expected: true,
    },
  ])('evaluates $caseName to $expected', ({ event, expected }) => {
    expect(
      evaluateIfConditionForSimulatedEvent(uminoJobIfCondition, event),
    ).toBe(expected);
  });
});

describe('umino-project.yml umino-job skips issues the owner was auto-assigned', () => {
  const uminoJobIfCondition = extractParsedWorkflowIfExpressionText(
    fs.readFileSync(
      path.join(__dirname, '../../../.github/workflows/umino-project.yml'),
      'utf8',
    ),
    { kind: 'job', name: 'umino-job' },
  );
  const humanOpenedIssueEvent: SimulatedGithubEvent = {
    eventName: 'issues',
    issueState: 'open',
    pullRequestState: null,
    action: 'opened',
    repository: 'HiromiShikata/some-repo',
    actor: 'HiromiShikata',
    issueAuthorType: 'User',
    boardAutoAddVariable: 'true',
    issueAssigneeLogins: ['HiromiShikata'],
  };

  test.each([
    {
      caseName:
        'human-created issue opened in a board-auto-add repository, already assigned to the owner',
      event: humanOpenedIssueEvent,
      expected: false,
    },
    {
      caseName:
        'human-created issue opened in a board-auto-add repository, not assigned to anyone',
      event: { ...humanOpenedIssueEvent, issueAssigneeLogins: [] },
      expected: false,
    },
    {
      caseName:
        'human-created issue opened in a board-auto-add repository, assigned only to another user',
      event: {
        ...humanOpenedIssueEvent,
        issueAssigneeLogins: ['someone-else'],
      },
      expected: false,
    },
    {
      caseName:
        'bot-created issue opened in a board-auto-add repository, assigned to the owner',
      event: {
        ...humanOpenedIssueEvent,
        actor: 'github-actions[bot]',
        issueAuthorType: 'Bot',
      },
      expected: true,
    },
    {
      caseName:
        'human-created issue reopened in a board-auto-add repository, assigned to the owner',
      event: { ...humanOpenedIssueEvent, action: 'reopened' },
      expected: true,
    },
    {
      caseName:
        'human-created issue opened in a repository without the variable, assigned to the owner',
      event: { ...humanOpenedIssueEvent, boardAutoAddVariable: undefined },
      expected: true,
    },
    {
      caseName:
        'human-created issue opened when the variable is false, assigned to the owner',
      event: { ...humanOpenedIssueEvent, boardAutoAddVariable: 'false' },
      expected: true,
    },
    {
      caseName:
        'pull request opened in a board-auto-add repository, with the owner as assignee',
      event: {
        ...humanOpenedIssueEvent,
        eventName: 'pull_request',
        issueState: null,
        pullRequestState: 'open',
      },
      expected: true,
    },
  ])(
    'returns $expected for $caseName',
    ({
      event,
      expected,
    }: {
      event: SimulatedGithubEvent;
      expected: boolean;
    }) => {
      expect(
        evaluateIfConditionForSimulatedEvent(uminoJobIfCondition, event),
      ).toBe(expected);
    },
  );
});

describe('umino-project.yml umino-job pull request condition with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI', () => {
  const uminoJobIfCondition = extractParsedWorkflowIfExpressionText(
    fs.readFileSync(
      path.join(__dirname, '../../../.github/workflows/umino-project.yml'),
      'utf8',
    ),
    { kind: 'job', name: 'umino-job' },
  );
  const pullRequestEvent: SimulatedGithubEvent = {
    eventName: 'pull_request',
    issueState: null,
    pullRequestState: 'open',
    action: 'opened',
    repository: 'HiromiShikata/some-repo',
    actor: 'HiromiShikata',
    issueAuthorType: 'User',
  };
  const issueEvent: SimulatedGithubEvent = {
    ...pullRequestEvent,
    eventName: 'issues',
    issueState: 'open',
    pullRequestState: null,
    action: 'opened',
  };

  test.each([
    {
      caseName: 'pull request opened in a repository with the variable true',
      event: {
        ...pullRequestEvent,
        action: 'opened',
        pullRequestChecksInRepositoryCi: 'true',
      },
      expected: false,
    },
    {
      caseName: 'pull request opened in a repository without the variable',
      event: { ...pullRequestEvent, action: 'opened' },
      expected: true,
    },
    {
      caseName: 'pull request reopened in a repository with the variable true',
      event: {
        ...pullRequestEvent,
        action: 'reopened',
        pullRequestChecksInRepositoryCi: 'true',
      },
      expected: false,
    },
    {
      caseName: 'pull request edited in a repository with the variable true',
      event: {
        ...pullRequestEvent,
        action: 'edited',
        pullRequestChecksInRepositoryCi: 'true',
      },
      expected: false,
    },
    {
      caseName:
        'pull request synchronize in a repository with the variable true',
      event: {
        ...pullRequestEvent,
        action: 'synchronize',
        pullRequestChecksInRepositoryCi: 'true',
      },
      expected: false,
    },
    {
      caseName: 'pull request reopened in a repository without the variable',
      event: { ...pullRequestEvent, action: 'reopened' },
      expected: true,
    },
    {
      caseName: 'pull request edited in a repository without the variable',
      event: { ...pullRequestEvent, action: 'edited' },
      expected: false,
    },
    {
      caseName: 'pull request synchronize in a repository without the variable',
      event: { ...pullRequestEvent, action: 'synchronize' },
      expected: true,
    },
    {
      caseName:
        'pull request synchronize in a repository with the variable false',
      event: {
        ...pullRequestEvent,
        action: 'synchronize',
        pullRequestChecksInRepositoryCi: 'false',
      },
      expected: true,
    },
    {
      caseName: 'pull request labeled in a repository with the variable true',
      event: {
        ...pullRequestEvent,
        action: 'labeled',
        pullRequestChecksInRepositoryCi: 'true',
      },
      expected: false,
    },
    {
      caseName: 'issue opened in a repository with the variable true',
      event: { ...issueEvent, pullRequestChecksInRepositoryCi: 'true' },
      expected: true,
    },
    {
      caseName: 'issue opened in a repository without the variable',
      event: issueEvent,
      expected: true,
    },
    {
      caseName: 'issue reopened in a repository with the variable true',
      event: {
        ...issueEvent,
        action: 'reopened',
        pullRequestChecksInRepositoryCi: 'true',
      },
      expected: true,
    },
  ])(
    'evaluates to $expected for $caseName',
    ({
      event,
      expected,
    }: {
      event: SimulatedGithubEvent;
      expected: boolean;
    }) => {
      expect(
        evaluateIfConditionForSimulatedEvent(uminoJobIfCondition, event),
      ).toBe(expected);
    },
  );
});

describe('umino-project.yml live issue state gate', () => {
  const workflowContent = fs.readFileSync(
    path.join(__dirname, '../../../.github/workflows/umino-project.yml'),
    'utf8',
  );

  type StepTarget = Parameters<typeof extractParsedWorkflowIfExpressionText>[1];

  const issuePathSteps: { label: string; target: StepTarget }[] = [
    {
      label: 'Select project board',
      target: { kind: 'step', name: 'Select project board' },
    },
    {
      label: 'Fetch add-project-board-item script',
      target: { kind: 'step', name: 'Fetch add-project-board-item script' },
    },
    {
      label: 'Install add-project-board-item dependencies',
      target: {
        kind: 'step',
        name: 'Install add-project-board-item dependencies',
      },
    },
    {
      label: 'Move issue to Awaiting Workspace',
      target: {
        kind: 'step',
        name: 'Move issue to ${{ env.awaiting_workspace }}',
      },
    },
    {
      label: 'clear field',
      target: { kind: 'step', runIncludes: 'CLEAR_FIELD_ID' },
    },
  ];

  const getUminoJobSteps = (): Record<string, unknown>[] => {
    const workflow: unknown = yaml.load(workflowContent);
    if (!isRecord(workflow) || !isRecord(workflow.jobs)) {
      throw new Error('workflow has no jobs map');
    }
    const uminoJob = workflow.jobs['umino-job'];
    if (!isRecord(uminoJob) || !isUnknownArray(uminoJob.steps)) {
      throw new Error('umino-job has no steps list');
    }
    return uminoJob.steps.filter(isRecord);
  };

  const ifExpressionOfStepWithUses = (
    usesPrefix: string,
    occurrence: number,
  ): string => {
    const matches = getUminoJobSteps().filter(
      (step) =>
        typeof step.uses === 'string' && step.uses.startsWith(usesPrefix),
    );
    const expression = matches[occurrence]?.if;
    if (typeof expression !== 'string') {
      throw new Error(`no if expression for ${usesPrefix} #${occurrence}`);
    }
    return expression;
  };

  const issueEvent = (
    action: string,
    liveIssueState: string,
  ): SimulatedGithubEvent => ({
    eventName: 'issues',
    issueState: 'open',
    liveIssueState,
    pullRequestState: null,
    action,
    repository: 'HiromiShikata/some-repo',
    actor: 'HiromiShikata',
  });

  const issuePathConditions: { name: string; expression: () => string }[] = [
    ...issuePathSteps.map(({ label, target }) => ({
      name: label,
      expression: () =>
        extractParsedWorkflowIfExpressionText(workflowContent, target),
    })),
    {
      name: 'actions/checkout (issue path)',
      expression: () => ifExpressionOfStepWithUses('actions/checkout@', 0),
    },
    {
      name: 'actions/setup-node (issue path)',
      expression: () => ifExpressionOfStepWithUses('actions/setup-node@', 0),
    },
  ];

  describe.each(issuePathConditions)(
    'issue-path step "$name"',
    ({ expression }) => {
      test.each([
        { action: 'reopened', live: 'closed', stale: 'open', expected: false },
        { action: 'opened', live: 'closed', stale: 'open', expected: false },
        { action: 'reopened', live: 'open', stale: 'closed', expected: true },
        { action: 'reopened', live: 'open', stale: 'open', expected: true },
        { action: 'opened', live: 'open', stale: 'open', expected: true },
      ])(
        'action=$action live=$live payload=$stale -> $expected',
        ({ action, live, stale, expected }) => {
          expect(
            evaluateIfConditionForSimulatedEvent(expression(), {
              ...issueEvent(action, live),
              issueState: stale,
            }),
          ).toBe(expected);
        },
      );

      test('never runs for a pull_request event', () => {
        expect(
          evaluateIfConditionForSimulatedEvent(expression(), {
            eventName: 'pull_request',
            issueState: null,
            liveIssueState: null,
            pullRequestState: 'open',
            action: 'opened',
            repository: 'HiromiShikata/some-repo',
            actor: 'HiromiShikata',
          }),
        ).toBe(false);
      });
    },
  );

  describe('Auto assign issue to owner', () => {
    const expression = (): string =>
      extractParsedWorkflowIfExpressionText(workflowContent, {
        kind: 'step',
        name: 'Auto assign issue to owner',
      });

    test.each([
      { action: 'opened', live: 'closed', expected: false },
      { action: 'opened', live: 'open', expected: true },
      { action: 'reopened', live: 'open', expected: false },
    ])(
      'action=$action live=$live -> $expected',
      ({ action, live, expected }) => {
        expect(
          evaluateIfConditionForSimulatedEvent(
            expression(),
            issueEvent(action, live),
          ),
        ).toBe(expected);
      },
    );
  });

  describe('Read live issue state step', () => {
    const findStep = (): Record<string, unknown> =>
      extractParsedWorkflowStep(workflowContent, 'live-issue-state');

    test('runs only for issues events and sits between the token step and the first checkout', () => {
      const steps = getUminoJobSteps();
      const stepIndex = steps.findIndex(
        (step) => step.id === 'live-issue-state',
      );
      const tokenIndex = steps.findIndex((step) => step.id === 'app-token');
      const checkoutIndex = steps.findIndex(
        (step) =>
          typeof step.uses === 'string' &&
          step.uses.startsWith('actions/checkout@'),
      );
      expect(tokenIndex).toBeGreaterThanOrEqual(0);
      expect(stepIndex).toBeGreaterThan(tokenIndex);
      expect(stepIndex).toBeLessThan(checkoutIndex);
      const expression = findStep().if;
      if (typeof expression !== 'string') {
        throw new Error('live-issue-state step has no if expression');
      }
      expect(
        evaluateIfConditionForSimulatedEvent(
          expression,
          issueEvent('reopened', 'open'),
        ),
      ).toBe(true);
      expect(
        evaluateIfConditionForSimulatedEvent(expression, {
          eventName: 'pull_request',
          issueState: null,
          pullRequestState: 'open',
          action: 'opened',
          repository: 'HiromiShikata/some-repo',
          actor: 'HiromiShikata',
        }),
      ).toBe(false);
    });

    test('keeps the job timeout at 7 minutes or less', () => {
      const workflow: unknown = yaml.load(workflowContent);
      if (!isRecord(workflow) || !isRecord(workflow.jobs)) {
        throw new Error('workflow has no jobs map');
      }
      const uminoJob = workflow.jobs['umino-job'];
      if (
        !isRecord(uminoJob) ||
        typeof uminoJob['timeout-minutes'] !== 'number'
      ) {
        throw new Error('umino-job has no numeric timeout-minutes');
      }
      expect(uminoJob['timeout-minutes']).toBeLessThanOrEqual(7);
    });

    const runStep = (stub: {
      body: string;
      curlExitCode: number;
    }): {
      exitCode: number | null;
      output: string;
      stderr: string;
      curlArgs: string;
    } => {
      const run = findStep().run;
      if (typeof run !== 'string') {
        throw new Error('live-issue-state step has no run script');
      }
      const sandbox = fs.mkdtempSync(
        path.join(os.tmpdir(), 'live-issue-state-'),
      );
      try {
        const bin = path.join(sandbox, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(
          path.join(bin, 'curl'),
          `#!/bin/bash\nprintf '%s\\n' "$@" > "$STUB_CURL_ARGS_FILE"\nprintf '%s' "$STUB_CURL_BODY"\n[ "$STUB_CURL_EXIT_CODE" = 0 ] || echo "curl: (22) The requested URL returned error" >&2\nexit "$STUB_CURL_EXIT_CODE"\n`,
          { mode: 0o755 },
        );
        const scriptPath = path.join(sandbox, 'step.sh');
        fs.writeFileSync(scriptPath, run);
        const outputFile = path.join(sandbox, 'github-output');
        fs.writeFileSync(outputFile, '');
        const argsFile = path.join(sandbox, 'curl-args');
        const result = spawnSync('bash', ['-e', scriptPath], {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH ?? ''}`,
            GH_TOKEN: 'stub_token',
            REPOSITORY: 'HiromiShikata/some-repo',
            ISSUE_NUMBER: '42',
            GITHUB_OUTPUT: outputFile,
            STUB_CURL_BODY: stub.body,
            STUB_CURL_EXIT_CODE: String(stub.curlExitCode),
            STUB_CURL_ARGS_FILE: argsFile,
          },
        });
        return {
          exitCode: result.status,
          output: fs.readFileSync(outputFile, 'utf8'),
          stderr: result.stderr,
          curlArgs: fs.existsSync(argsFile)
            ? fs.readFileSync(argsFile, 'utf8')
            : '',
        };
      } finally {
        fs.rmSync(sandbox, { recursive: true, force: true });
      }
    };

    test.each([
      { body: '{"state":"open"}', expectedOutput: 'state=open\n' },
      { body: '{"state":"closed"}', expectedOutput: 'state=closed\n' },
    ])('records $expectedOutput for body $body', ({ body, expectedOutput }) => {
      const result = runStep({ body, curlExitCode: 0 });
      expect(result.exitCode).toBe(0);
      expect(result.output).toBe(expectedOutput);
      expect(result.curlArgs).toContain(
        'https://api.github.com/repos/HiromiShikata/some-repo/issues/42',
      );
      expect(result.curlArgs).toContain('Authorization: Bearer stub_token');
    });

    test.each([
      { name: 'unexpected state', body: '{"state":"merged"}', curlExitCode: 0 },
      { name: 'invalid JSON', body: 'not json', curlExitCode: 0 },
      { name: 'missing state', body: '{}', curlExitCode: 0 },
      {
        name: 'HTTP failure',
        body: '{"message":"Not Found"}',
        curlExitCode: 22,
      },
    ])('fails visibly without output on $name', ({ body, curlExitCode }) => {
      const result = runStep({ body, curlExitCode });
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toBe('');
      expect(result.stderr).not.toBe('');
    });
  });
});
