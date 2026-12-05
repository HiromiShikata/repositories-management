import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

type CommitLintCase = {
  name: string;
  eventAction: string;
  eventBefore: string;
  prHeadSha: string;
  expectedExitCode: number;
};

const runGit = (repositoryDirectory: string, ...args: string[]): string => {
  const result = spawnSync('git', ['-C', repositoryDirectory, ...args], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(result.stderr);
  }
  return result.stdout.trim();
};

const runCommitLintFallbackCase = (
  prHeadSha: string,
): { status: number | null; toArgument: string; headSha: string } => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'pull-request-commit-lint-fallback-'),
  );
  try {
    runGit(temporaryDirectory, 'init', '-q');
    runGit(temporaryDirectory, 'config', 'user.name', 'Test Author');
    runGit(temporaryDirectory, 'config', 'user.email', 'test@example.com');
    fs.writeFileSync(path.join(temporaryDirectory, 'file'), 'initial\n');
    runGit(temporaryDirectory, 'add', 'file');
    runGit(temporaryDirectory, 'commit', '-qm', 'initial');
    const eventBefore = runGit(temporaryDirectory, 'rev-parse', 'HEAD');
    runGit(temporaryDirectory, 'branch', '-M', 'main');
    runGit(temporaryDirectory, 'branch', 'origin/main', 'main');
    fs.writeFileSync(path.join(temporaryDirectory, 'file'), 'head\n');
    runGit(temporaryDirectory, 'commit', '-qam', 'head');
    const headSha = runGit(temporaryDirectory, 'rev-parse', 'HEAD');
    const commitlintArgumentsPath = path.join(temporaryDirectory, 'arguments');
    const commitlintPath = path.join(temporaryDirectory, 'commitlint');
    fs.writeFileSync(
      commitlintPath,
      '#!/bin/bash\nprintf \'%s\\n\' "$@" > "$COMMITLINT_ARGUMENTS_PATH"\n',
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(temporaryDirectory, 'config.js'),
      'module.exports = {};\n',
    );
    const result = spawnSync(
      'bash',
      [path.join(__dirname, '../../../scripts/pull-request-commit-lint.sh')],
      {
        cwd: temporaryDirectory,
        encoding: 'utf8',
        env: {
          ...process.env,
          EVENT_ACTION: 'synchronize',
          EVENT_BEFORE: eventBefore,
          DEFAULT_BRANCH_REF: 'origin/main',
          PR_HEAD_SHA: prHeadSha,
          COMMITLINT_BIN: commitlintPath,
          COMMITLINT_CONFIG: path.join(temporaryDirectory, 'config.js'),
          COMMITLINT_ARGUMENTS_PATH: commitlintArgumentsPath,
        },
      },
    );
    const argumentsText = fs.readFileSync(commitlintArgumentsPath, 'utf8');
    const toArgument = argumentsText
      .split('\n')
      .find((argument) => argument.startsWith('--to='));
    if (toArgument === undefined) {
      throw new Error('commitlint did not receive a --to argument');
    }
    return {
      status: result.status,
      toArgument: toArgument.slice('--to='.length),
      headSha,
    };
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
};

describe('pull-request-commit-lint.sh', () => {
  const testCases: CommitLintCase[] = [
    {
      name: 'pull_request opened uses the default branch start and HEAD end',
      eventAction: 'opened',
      eventBefore: '',
      prHeadSha: '',
      expectedExitCode: 0,
    },
    {
      name: 'synchronize with an ancestor EVENT_BEFORE uses the default branch start',
      eventAction: 'synchronize',
      eventBefore: 'ancestor',
      prHeadSha: '',
      expectedExitCode: 0,
    },
    {
      name: 'synchronize with an all-zero EVENT_BEFORE uses the default branch start',
      eventAction: 'synchronize',
      eventBefore: 'all-zero',
      prHeadSha: '',
      expectedExitCode: 0,
    },
    {
      name: 'synchronize with a non-ancestor EVENT_BEFORE uses the default branch start',
      eventAction: 'synchronize',
      eventBefore: 'non-ancestor',
      prHeadSha: '',
      expectedExitCode: 0,
    },
    {
      name: 'synchronize with EVENT_BEFORE absent from history uses the default branch start',
      eventAction: 'synchronize',
      eventBefore: 'absent',
      prHeadSha: '',
      expectedExitCode: 0,
    },
    {
      name: 'edited pull request uses the default branch start',
      eventAction: 'edited',
      eventBefore: '',
      prHeadSha: '',
      expectedExitCode: 0,
    },
    {
      name: 'reopened pull request uses the default branch start',
      eventAction: 'reopened',
      eventBefore: '',
      prHeadSha: '',
      expectedExitCode: 0,
    },
    {
      name: 'an existing PR_HEAD_SHA sets the end',
      eventAction: 'opened',
      eventBefore: '',
      prHeadSha: 'existing',
      expectedExitCode: 0,
    },
    {
      name: 'a non-existent PR_HEAD_SHA keeps HEAD as the end',
      eventAction: 'opened',
      eventBefore: '',
      prHeadSha: 'missing',
      expectedExitCode: 0,
    },
    {
      name: 'the commitlint exit status is propagated',
      eventAction: 'opened',
      eventBefore: '',
      prHeadSha: '',
      expectedExitCode: 17,
    },
  ];

  test.each(testCases)('$name', (testCase) => {
    const temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'pull-request-commit-lint-'),
    );
    try {
      runGit(temporaryDirectory, 'init', '-q');
      runGit(temporaryDirectory, 'config', 'user.name', 'Test Author');
      runGit(temporaryDirectory, 'config', 'user.email', 'test@example.com');
      fs.writeFileSync(path.join(temporaryDirectory, 'file'), 'initial\n');
      runGit(temporaryDirectory, 'add', 'file');
      runGit(temporaryDirectory, 'commit', '-qm', 'initial');
      const ancestorSha = runGit(temporaryDirectory, 'rev-parse', 'HEAD');
      runGit(temporaryDirectory, 'branch', '-M', 'main');
      runGit(temporaryDirectory, 'branch', 'origin/main', 'main');
      fs.writeFileSync(path.join(temporaryDirectory, 'file'), 'head\n');
      runGit(temporaryDirectory, 'commit', '-qam', 'head');
      const headSha = runGit(temporaryDirectory, 'rev-parse', 'HEAD');
      fs.writeFileSync(
        path.join(temporaryDirectory, 'config.js'),
        'module.exports = {};\n',
      );
      const commitlintArgumentsPath = path.join(
        temporaryDirectory,
        'arguments',
      );
      const commitlintPath = path.join(temporaryDirectory, 'commitlint');
      fs.writeFileSync(
        commitlintPath,
        '#!/bin/bash\nprintf \'%s\\n\' "$@" > "$COMMITLINT_ARGUMENTS_PATH"\nexit "${COMMITLINT_EXIT_STATUS:-0}"\n',
        { mode: 0o755 },
      );
      runGit(temporaryDirectory, 'branch', 'divergent', 'origin/main');
      runGit(temporaryDirectory, 'checkout', '-q', 'divergent');
      fs.writeFileSync(path.join(temporaryDirectory, 'file'), 'divergent\n');
      runGit(temporaryDirectory, 'commit', '-qam', 'divergent');
      const nonAncestorSha = runGit(temporaryDirectory, 'rev-parse', 'HEAD');
      runGit(temporaryDirectory, 'checkout', '-q', 'main');
      const eventBefore =
        testCase.eventBefore === 'ancestor'
          ? ancestorSha
          : testCase.eventBefore === 'all-zero'
            ? '0'.repeat(40)
            : testCase.eventBefore === 'non-ancestor'
              ? nonAncestorSha
              : testCase.eventBefore === 'absent'
                ? 'not-a-commit'
                : '';
      const prHeadSha =
        testCase.prHeadSha === 'existing'
          ? ancestorSha
          : testCase.prHeadSha === 'missing'
            ? 'not-a-commit'
            : '';
      const result = spawnSync(
        'bash',
        [path.join(__dirname, '../../../scripts/pull-request-commit-lint.sh')],
        {
          cwd: temporaryDirectory,
          encoding: 'utf8',
          env: {
            ...process.env,
            EVENT_ACTION: testCase.eventAction,
            EVENT_BEFORE: eventBefore,
            DEFAULT_BRANCH_REF: 'origin/main',
            PR_HEAD_SHA: prHeadSha,
            COMMITLINT_BIN: commitlintPath,
            COMMITLINT_CONFIG: path.join(temporaryDirectory, 'config.js'),
            COMMITLINT_ARGUMENTS_PATH: commitlintArgumentsPath,
            COMMITLINT_EXIT_STATUS: String(testCase.expectedExitCode),
          },
        },
      );
      expect(result.status).toBe(testCase.expectedExitCode);
      expect(result.stdout).toContain(
        `Computed commit-lint range start (--from): ${'origin/main'}`,
      );
      expect(result.stdout).toContain(
        `Computed commit-lint range end (--to): ${
          testCase.prHeadSha === 'existing' ? ancestorSha : headSha
        }`,
      );
      expect(
        fs.readFileSync(commitlintArgumentsPath, 'utf8').trim().split('\n'),
      ).toEqual([
        '--from=origin/main',
        `--to=${testCase.prHeadSha === 'existing' ? ancestorSha : headSha}`,
        '--config',
        path.join(temporaryDirectory, 'config.js'),
      ]);
    } finally {
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });

  test('a commit from an earlier synchronize push remains in the lint range', () => {
    const temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'pull-request-commit-lint-issue-701-'),
    );
    try {
      runGit(temporaryDirectory, 'init', '-q');
      runGit(temporaryDirectory, 'config', 'user.name', 'Test Author');
      runGit(temporaryDirectory, 'config', 'user.email', 'test@example.com');
      fs.writeFileSync(path.join(temporaryDirectory, 'file'), 'initial\n');
      runGit(temporaryDirectory, 'add', 'file');
      runGit(temporaryDirectory, 'commit', '-qm', 'initial');
      runGit(temporaryDirectory, 'branch', '-M', 'main');
      runGit(temporaryDirectory, 'branch', 'origin/main', 'main');

      runGit(temporaryDirectory, 'checkout', '-qb', 'pull-request');
      fs.writeFileSync(path.join(temporaryDirectory, 'file'), 'previous\n');
      runGit(temporaryDirectory, 'commit', '-qam', 'previous push');
      const previousPushSha = runGit(temporaryDirectory, 'rev-parse', 'HEAD');
      fs.writeFileSync(path.join(temporaryDirectory, 'file'), 'current\n');
      runGit(temporaryDirectory, 'commit', '-qam', 'current push');
      const pullRequestHeadSha = runGit(
        temporaryDirectory,
        'rev-parse',
        'HEAD',
      );

      runGit(temporaryDirectory, 'checkout', '-q', 'main');
      fs.writeFileSync(path.join(temporaryDirectory, 'base'), 'base tip\n');
      runGit(temporaryDirectory, 'add', 'base');
      runGit(temporaryDirectory, 'commit', '-qm', 'base branch tip');
      const foreignBaseTipSha = runGit(temporaryDirectory, 'rev-parse', 'HEAD');
      runGit(
        temporaryDirectory,
        'merge',
        '--no-ff',
        'pull-request',
        '-m',
        'synthetic merge ref',
      );

      const commitlintArgumentsPath = path.join(
        temporaryDirectory,
        'arguments',
      );
      const commitlintPath = path.join(temporaryDirectory, 'commitlint');
      fs.writeFileSync(
        commitlintPath,
        '#!/bin/bash\nprintf \'%s\\n\' "$@" > "$COMMITLINT_ARGUMENTS_PATH"\n',
        { mode: 0o755 },
      );
      fs.writeFileSync(
        path.join(temporaryDirectory, 'config.js'),
        'module.exports = {};\n',
      );

      const result = spawnSync(
        'bash',
        [path.join(__dirname, '../../../scripts/pull-request-commit-lint.sh')],
        {
          cwd: temporaryDirectory,
          encoding: 'utf8',
          env: {
            ...process.env,
            EVENT_ACTION: 'synchronize',
            EVENT_BEFORE: previousPushSha,
            DEFAULT_BRANCH_REF: 'origin/main',
            PR_HEAD_SHA: pullRequestHeadSha,
            COMMITLINT_BIN: commitlintPath,
            COMMITLINT_CONFIG: path.join(temporaryDirectory, 'config.js'),
            COMMITLINT_ARGUMENTS_PATH: commitlintArgumentsPath,
          },
        },
      );

      expect(result.status).toBe(0);
      const toSha = fs
        .readFileSync(commitlintArgumentsPath, 'utf8')
        .split('\n')
        .find((argument) => argument.startsWith('--to='))
        ?.slice('--to='.length);
      expect(toSha).toBe(pullRequestHeadSha);
      expect(toSha).toBe(pullRequestHeadSha);
      expect(
        runGit(temporaryDirectory, 'rev-list', `origin/main..${toSha}`),
      ).toContain(previousPushSha);
      expect(foreignBaseTipSha).not.toBe(previousPushSha);
    } finally {
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });

  test('an empty PR_HEAD_SHA ends the executed range at HEAD', () => {
    const result = runCommitLintFallbackCase('');

    expect(result.status).toBe(0);
    expect(result.toArgument).toBe(result.headSha);
  });

  test('a non-existent PR_HEAD_SHA ends the executed range at HEAD', () => {
    const result = runCommitLintFallbackCase(
      'abcdef0123456789abcdef0123456789abcdef01',
    );

    expect(result.status).toBe(0);
    expect(result.toArgument).toBe(result.headSha);
  });
});
