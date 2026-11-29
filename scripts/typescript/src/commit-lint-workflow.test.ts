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

const lintCommitsStepName = 'Lint commits';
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
  ];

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
