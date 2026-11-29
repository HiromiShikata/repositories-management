import { spawnSync, type SpawnSyncReturns } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const workflowPath = path.join(
  __dirname,
  '../../../.github/workflows/umino-project.yml',
);
const workflowContent = fs.readFileSync(workflowPath, 'utf8');

const stepKeyIndentation = 8;
const scriptIndentation = 10;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const extractStepBlock = (stepName: string): string => {
  const stepStart = workflowContent.indexOf(`- name: ${stepName}`);
  expect(stepStart).toBeGreaterThanOrEqual(0);
  const nextStep = workflowContent.indexOf('- name:', stepStart + 1);
  return nextStep === -1
    ? workflowContent.slice(stepStart)
    : workflowContent.slice(stepStart, nextStep);
};

const extractRunScript = (stepName: string): string => {
  const stepBlock = extractStepBlock(stepName);
  const lines = stepBlock.split('\n');
  const runLineIndex = lines.findIndex((line) => /^\s*run: \|\s*$/.test(line));
  expect(runLineIndex).toBeGreaterThanOrEqual(0);
  const scriptLines: string[] = [];
  for (const line of lines.slice(runLineIndex + 1)) {
    if (line.trim() === '') {
      scriptLines.push('');
      continue;
    }
    const indentation = line.length - line.trimStart().length;
    if (indentation <= stepKeyIndentation) {
      break;
    }
    scriptLines.push(line.slice(scriptIndentation));
  }
  return scriptLines.join('\n');
};

const dontMergeStepNameMatch = workflowContent.match(/- name: (Check for [^\n]+)/);
expect(dontMergeStepNameMatch).not.toBeNull();
const dontMergeStepName = dontMergeStepNameMatch?.[1] ?? '';
const dontMergeMarkerMatch = extractStepBlock(dontMergeStepName).match(
  /grep -Hn '([^']+)'/,
);
expect(dontMergeMarkerMatch).not.toBeNull();
const dontMergeMarker = dontMergeMarkerMatch?.[1] ?? '';

const lintCommitsStepName = 'Lint commits';
const commitlintBinaryPath = '/tmp/commitlint-run/node_modules/.bin/commitlint';
const defaultBranchRefSentinel = 'origin/main-default-branch-sentinel';
const allZeroPlaceholderSha = '0'.repeat(40);
const neverCommittedSha = 'abcdef0123456789abcdef0123456789abcdef01';

const runGit = (args: string[], cwd: string): string => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed in ${cwd}: ${result.stdout}${result.stderr}`,
    );
  }
  return result.stdout.trim();
};

const writeFileAndCommit = (
  cwd: string,
  fileName: string,
  content: string,
  message: string,
): string => {
  fs.writeFileSync(path.join(cwd, fileName), content);
  runGit(['add', fileName], cwd);
  runGit(['commit', '-m', message], cwd);
  return runGit(['rev-parse', 'HEAD'], cwd);
};

type PullRequestMergeRefFixture = {
  sandboxDir: string;
  previousPushHeadCommit: string;
  pullRequestHeadCommit: string;
  foreignBaseTipCommit: string;
  unrelatedOrphanCommit: string;
  syntheticMergeCommit: string;
};

const createPullRequestMergeRefFixture = (): PullRequestMergeRefFixture => {
  const sandboxDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'commit-lint-workflow-fixture-'),
  );
  runGit(['init', '-q', '-b', 'main'], sandboxDir);
  runGit(['config', 'user.email', 'fixture@example.com'], sandboxDir);
  runGit(['config', 'user.name', 'Fixture Author'], sandboxDir);
  writeFileAndCommit(
    sandboxDir,
    'README.md',
    'ancestor\n',
    'chore: common ancestor commit',
  );

  runGit(['checkout', '-b', 'force-pushed-away'], sandboxDir);
  const unrelatedOrphanCommit = writeFileAndCommit(
    sandboxDir,
    'orphan.txt',
    'a commit that never becomes an ancestor of the merge ref\n',
    'chore: commit left behind by a force-push or rebase',
  );

  runGit(['checkout', 'main'], sandboxDir);
  runGit(['checkout', '-b', 'pr-head'], sandboxDir);
  const previousPushHeadCommit = writeFileAndCommit(
    sandboxDir,
    'feature.txt',
    'previous push\n',
    'feat: previous push commit',
  );
  const pullRequestHeadCommit = writeFileAndCommit(
    sandboxDir,
    'feature.txt',
    'current push\n',
    'feat: pull request head commit',
  );

  runGit(['checkout', 'main'], sandboxDir);
  runGit(['checkout', '-b', 'base-tip'], sandboxDir);
  const foreignBaseTipCommit = writeFileAndCommit(
    sandboxDir,
    'unrelated.txt',
    'base branch moved on while the pull request was open\n',
    'revert(orphan-check): unrelated base branch commit',
  );

  runGit(
    ['merge', '--no-ff', 'pr-head', '-m', 'synthetic pull request merge ref'],
    sandboxDir,
  );
  const syntheticMergeCommit = runGit(['rev-parse', 'HEAD'], sandboxDir);
  runGit(['checkout', '--detach', syntheticMergeCommit], sandboxDir);

  return {
    sandboxDir,
    previousPushHeadCommit,
    pullRequestHeadCommit,
    foreignBaseTipCommit,
    unrelatedOrphanCommit,
    syntheticMergeCommit,
  };
};

const removeFixture = (fixture: PullRequestMergeRefFixture): void => {
  fs.rmSync(fixture.sandboxDir, { recursive: true, force: true });
};

type LintCommitsStepRunRequest = {
  cwd: string;
  eventAction: string;
  eventBefore: string;
  defaultBranchRef: string;
  pullRequestHeadSha: string;
};

type LintCommitsStepRunResult = {
  status: number | null;
  output: string;
  commitlintArguments: string[] | undefined;
};

const runLintCommitsStep = ({
  cwd,
  eventAction,
  eventBefore,
  defaultBranchRef,
  pullRequestHeadSha,
}: LintCommitsStepRunRequest): LintCommitsStepRunResult => {
  const stubDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'commit-lint-workflow-stub-'),
  );
  try {
    const commitlintLogPath = path.join(
      stubDirectory,
      'commitlint-arguments.log',
    );
    const commitlintStubPath = path.join(stubDirectory, 'commitlint-stub.sh');
    fs.writeFileSync(
      commitlintStubPath,
      '#!/usr/bin/env bash\nprintf \'%s\\n\' "$@" > "$STUB_COMMITLINT_LOG"\nexit 0\n',
      { mode: 0o755 },
    );

    const script = extractRunScript(lintCommitsStepName).replace(
      commitlintBinaryPath,
      commitlintStubPath,
    );
    expect(script).not.toContain(commitlintBinaryPath);

    const outcome = spawnSync('bash', ['-c', `set -e\n${script}`], {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        NODE_PATH: '/tmp/commitlint-run/node_modules',
        EVENT_ACTION: eventAction,
        EVENT_BEFORE: eventBefore,
        DEFAULT_BRANCH_REF: defaultBranchRef,
        PR_HEAD_SHA: pullRequestHeadSha,
        STUB_COMMITLINT_LOG: commitlintLogPath,
        GITHUB_WORKSPACE: cwd,
      },
    });

    const commitlintArguments = fs.existsSync(commitlintLogPath)
      ? fs
          .readFileSync(commitlintLogPath, 'utf8')
          .split('\n')
          .filter((line) => line.length > 0)
      : undefined;

    return {
      status: outcome.status,
      output: `${outcome.stdout}${outcome.stderr}`,
      commitlintArguments,
    };
  } finally {
    fs.rmSync(stubDirectory, { recursive: true, force: true });
  }
};

const argumentValue = (
  commitlintArguments: string[] | undefined,
  flagPrefix: string,
): string => {
  if (commitlintArguments === undefined) {
    throw new Error('commitlint was never invoked by the Lint commits step');
  }
  const match = commitlintArguments.find((argument) =>
    argument.startsWith(flagPrefix),
  );
  if (match === undefined) {
    throw new Error(
      `no ${flagPrefix} argument was passed to commitlint; received: ${commitlintArguments.join(' ')}`,
    );
  }
  return match.slice(flagPrefix.length);
};

describe('Lint commits step range end on a pull request synchronize event (https://github.com/HiromiShikata/repositories-management/issues/701)', () => {
  test('excludes a foreign commit that only reached the synthetic merge-ref HEAD through the base branch tip', () => {
    const fixture = createPullRequestMergeRefFixture();
    try {
      const result = runLintCommitsStep({
        cwd: fixture.sandboxDir,
        eventAction: 'synchronize',
        eventBefore: fixture.previousPushHeadCommit,
        defaultBranchRef: defaultBranchRefSentinel,
        pullRequestHeadSha: fixture.pullRequestHeadCommit,
      });
      expect(result.status).toBe(0);

      const toArgument = argumentValue(result.commitlintArguments, '--to=');
      const rangeCommits = runGit(
        ['rev-list', `${fixture.previousPushHeadCommit}..${toArgument}`],
        fixture.sandboxDir,
      )
        .split('\n')
        .filter((line) => line.length > 0);

      expect(rangeCommits).not.toContain(fixture.foreignBaseTipCommit);
    } finally {
      removeFixture(fixture);
    }
  });
});

describe('Lint commits step range end fallback when no pull request head sha is available', () => {
  test('ends the linted range at HEAD when PR_HEAD_SHA is empty, exactly as it does today', () => {
    const fixture = createPullRequestMergeRefFixture();
    try {
      const result = runLintCommitsStep({
        cwd: fixture.sandboxDir,
        eventAction: 'synchronize',
        eventBefore: fixture.previousPushHeadCommit,
        defaultBranchRef: defaultBranchRefSentinel,
        pullRequestHeadSha: '',
      });
      expect(result.status).toBe(0);
      expect(argumentValue(result.commitlintArguments, '--to=')).toBe('HEAD');
    } finally {
      removeFixture(fixture);
    }
  });

  test('ends the linted range at HEAD when PR_HEAD_SHA does not correspond to an existing commit object', () => {
    const fixture = createPullRequestMergeRefFixture();
    try {
      const result = runLintCommitsStep({
        cwd: fixture.sandboxDir,
        eventAction: 'synchronize',
        eventBefore: fixture.previousPushHeadCommit,
        defaultBranchRef: defaultBranchRefSentinel,
        pullRequestHeadSha: neverCommittedSha,
      });
      expect(result.status).toBe(0);
      expect(argumentValue(result.commitlintArguments, '--to=')).toBe('HEAD');
    } finally {
      removeFixture(fixture);
    }
  });
});

type FromRefScenario = {
  name: string;
  eventAction: string;
  eventBeforeSelector: (fixture: PullRequestMergeRefFixture) => string;
  expectedFromRefSelector: (fixture: PullRequestMergeRefFixture) => string;
};

const fromRefScenarios: FromRefScenario[] = [
  {
    name: 'synchronize with EVENT_BEFORE a valid ancestor narrows FROM_REF to EVENT_BEFORE',
    eventAction: 'synchronize',
    eventBeforeSelector: (fixture) => fixture.previousPushHeadCommit,
    expectedFromRefSelector: (fixture) => fixture.previousPushHeadCommit,
  },
  {
    name: 'a newly opened pull request falls back to the default branch tip',
    eventAction: 'opened',
    eventBeforeSelector: () => '',
    expectedFromRefSelector: () => defaultBranchRefSentinel,
  },
  {
    name: 'an edited pull request falls back to the default branch tip',
    eventAction: 'edited',
    eventBeforeSelector: () => '',
    expectedFromRefSelector: () => defaultBranchRefSentinel,
  },
  {
    name: 'a reopened pull request falls back to the default branch tip',
    eventAction: 'reopened',
    eventBeforeSelector: () => '',
    expectedFromRefSelector: () => defaultBranchRefSentinel,
  },
  {
    name: 'synchronize with EVENT_BEFORE existing but not an ancestor (force-push or rebase) falls back to the default branch tip',
    eventAction: 'synchronize',
    eventBeforeSelector: (fixture) => fixture.unrelatedOrphanCommit,
    expectedFromRefSelector: () => defaultBranchRefSentinel,
  },
  {
    name: 'synchronize with EVENT_BEFORE as the all-zero placeholder sha falls back to the default branch tip',
    eventAction: 'synchronize',
    eventBeforeSelector: () => allZeroPlaceholderSha,
    expectedFromRefSelector: () => defaultBranchRefSentinel,
  },
  {
    name: 'synchronize with EVENT_BEFORE absent from the fetched history falls back to the default branch tip',
    eventAction: 'synchronize',
    eventBeforeSelector: () => neverCommittedSha,
    expectedFromRefSelector: () => defaultBranchRefSentinel,
  },
];

describe('Lint commits step FROM_REF computation (pinned, this fix does not touch it)', () => {
  test.each(fromRefScenarios)(
    '$name',
    ({ eventAction, eventBeforeSelector, expectedFromRefSelector }) => {
      const fixture = createPullRequestMergeRefFixture();
      try {
        const result = runLintCommitsStep({
          cwd: fixture.sandboxDir,
          eventAction,
          eventBefore: eventBeforeSelector(fixture),
          defaultBranchRef: defaultBranchRefSentinel,
          pullRequestHeadSha: fixture.pullRequestHeadCommit,
        });
        expect(result.status).toBe(0);
        expect(argumentValue(result.commitlintArguments, '--from=')).toBe(
          expectedFromRefSelector(fixture),
        );
        expect(result.output).toContain(
          `Computed commit-lint range start (--from): ${expectedFromRefSelector(fixture)}`,
        );
      } finally {
        removeFixture(fixture);
      }
    },
  );
});

const bareIssueNumberShorthandStepName =
  'Check for bare issue-number shorthand';
const installCommitlintStepName = 'Install commitlint';
const prTitleConventionalCommitStepName =
  'Check PR title follows conventional commit format';

type GitHubActionsExpressionContext = {
  github: {
    head_ref: string;
    event_name: string;
    event?: {
      action?: string;
      pull_request?: { user?: { login?: string } };
    };
    actor?: string;
    repository?: string;
  };
  vars?: Record<string, string | undefined>;
};

const extractIfConditionExpression = (stepName: string): string => {
  const stepBlock = extractStepBlock(stepName);
  const lines = stepBlock.split('\n');
  const ifLineIndex = lines.findIndex((line) => /^\s*if:\s*/.test(line));
  if (ifLineIndex < 0) {
    throw new Error(`no if: line found in step block for: ${stepName}`);
  }
  const ifLineIndentation =
    lines[ifLineIndex].length - lines[ifLineIndex].trimStart().length;
  const firstLine = lines[ifLineIndex].replace(/^\s*if:\s*/, '').trim();
  const continuation: string[] = [];
  for (const line of lines.slice(ifLineIndex + 1)) {
    if (line.trim() === '') continue;
    if (line.length - line.trimStart().length <= ifLineIndentation) break;
    continuation.push(line.trim());
  }
  return [firstLine, ...continuation]
    .filter((part) => !/^[>|][-+]?$/.test(part))
    .join(' ');
};

const evaluateGitHubActionsIfExpression = (
  expression: string,
  context: GitHubActionsExpressionContext,
): boolean => {
  const resolveOperand = (token: string): string => {
    const trimmed = token.trim();
    const quotedStringMatch = trimmed.match(/^'([^']*)'$/);
    if (quotedStringMatch !== null) {
      return quotedStringMatch[1];
    }
    if (trimmed === 'github.head_ref') {
      return context.github.head_ref;
    }
    const githubTerm = trimmed.match(/^github\.(.+)$/);
    if (githubTerm !== null) {
      const path = githubTerm[1].split('.');
      let value: unknown = context.github;
      for (const segment of path) {
        if (!isRecord(value) || !(segment in value)) {
          throw new Error(`unsupported operand in GitHub Actions expression evaluator: ${trimmed}`);
        }
        value = value[segment];
      }
      if (typeof value !== 'string') {
        throw new Error(`unsupported operand in GitHub Actions expression evaluator: ${trimmed}`);
      }
      return value;
    }
    const varsTerm = trimmed.match(/^vars\.([A-Za-z_][A-Za-z0-9_]*)$/);
    if (varsTerm !== null) {
      const value = context.vars?.[varsTerm[1]];
      if (value !== undefined) return value;
      return '';
    }
    if (trimmed === 'always()') {
      return 'true';
    }
    throw new Error(
      `unsupported operand in GitHub Actions expression evaluator: ${trimmed}`,
    );
  };

  const evaluateComparison = (comparison: string): boolean => {
    const notEqualMatch = comparison.match(/^(.+?)!=(.+)$/);
    if (notEqualMatch !== null) {
      return (
        resolveOperand(notEqualMatch[1]) !== resolveOperand(notEqualMatch[2])
      );
    }
    const equalMatch = comparison.match(/^(.+?)==(.+)$/);
    if (equalMatch !== null) {
      return resolveOperand(equalMatch[1]) === resolveOperand(equalMatch[2]);
    }
    throw new Error(
      `unsupported comparison in GitHub Actions expression evaluator: ${comparison}`,
    );
  };

  const substituted = expression.replace(/always\(\)/g, 'true');
  if (/[()!|]/.test(substituted)) {
    const replaceOperand = (match: string): string =>
      JSON.stringify(resolveOperand(match));
    const javascriptExpression = substituted.replace(
      /(?:github\.[A-Za-z0-9_.]+|vars\.[A-Za-z0-9_]+|'[^']*'|true|false)/g,
      (token) =>
        token === 'true' || token === 'false' || token.startsWith("'")
          ? token
          : replaceOperand(token),
    );
    const evaluated: unknown = eval(javascriptExpression);
    if (typeof evaluated !== 'boolean') {
      throw new Error(`expected boolean result for expression: ${expression}`);
    }
    return evaluated;
  }
  return expression.split('&&').map(evaluateComparison).every(Boolean);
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
          github: { head_ref: 'fleet-live', event_name: 'pull_request' },
          vars: {},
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
          github: {
            head_ref: 'fleet-live-to-main',
            event_name: 'pull_request',
          },
          vars: {},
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
          github: { head_ref: 'i757', event_name: 'pull_request' },
          vars: {},
        }),
      ).toBe(true);
    },
  );
});

describe('"Check PR title follows conventional commit format" step is never skipped based on github.head_ref (https://github.com/HiromiShikata/repositories-management/issues/757)', () => {
  test.each(['fleet-live', 'fleet-live-to-main', 'i757'])(
    'does not reference github.head_ref and runs for a pull_request event when github.head_ref is %s',
    (headRef) => {
      const expression = extractIfConditionExpression(
        prTitleConventionalCommitStepName,
      );
      expect(expression).not.toContain('github.head_ref');
      expect(
        evaluateGitHubActionsIfExpression(expression, {
          github: { head_ref: headRef, event_name: 'pull_request' },
          vars: {},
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
    expect(extractStepBlock('Checkout code')).toContain(
      'persist-credentials: false',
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

describe('commit-lint steps with PULL_REQUEST_CHECKS_IN_REPOSITORY_CI', () => {
  const commitLintStepNames = [
    lintCommitsStepName,
    prTitleConventionalCommitStepName,
    dontMergeStepName,
  ];

  test('derives the marker from the workflow grep command', () => {
    expect(dontMergeMarker).toBeTruthy();
    expect(extractRunScript(dontMergeStepName)).toContain(dontMergeMarker);
  });

  test.each(commitLintStepNames)('%s is skipped when repository CI is enabled', (stepName) => {
    expect(
      evaluateGitHubActionsIfExpression(extractIfConditionExpression(stepName), {
        github: { head_ref: 'feature', event_name: 'pull_request' },
        vars: { PULL_REQUEST_CHECKS_IN_REPOSITORY_CI: 'true' },
      }),
    ).toBe(false);
  });

  test.each(commitLintStepNames)('%s runs when repository CI is not enabled', (stepName) => {
    expect(
      evaluateGitHubActionsIfExpression(extractIfConditionExpression(stepName), {
        github: { head_ref: 'feature', event_name: 'pull_request' },
        vars: {},
      }),
    ).toBe(true);
  });
});
