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

type SyntheticMergeRefFixture = {
  directory: string;
  previousPushHeadSha: string;
  pullRequestHeadSha: string;
  foreignBaseTipSha: string;
  mergeRefHeadSha: string;
};

const commitFile = (
  directory: string,
  fileName: string,
  content: string,
  message: string,
): string => {
  fs.writeFileSync(path.join(directory, fileName), content);
  runGit(directory, 'add', fileName);
  runGit(directory, 'commit', '-qm', message);
  return runGit(directory, 'rev-parse', 'HEAD');
};

const createSyntheticMergeRefFixture = (): SyntheticMergeRefFixture => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'pull-request-commit-lint-merge-ref-'),
  );
  runGit(directory, 'init', '-q', '-b', 'main');
  runGit(directory, 'config', 'user.name', 'Test Author');
  runGit(directory, 'config', 'user.email', 'test@example.com');
  commitFile(directory, 'common', 'common\n', 'common');
  runGit(directory, 'checkout', '-qb', 'pr-head');
  const previousPushHeadSha = commitFile(directory, 'feature', 'previous\n', 'previous push');
  const pullRequestHeadSha = commitFile(directory, 'feature', 'current\n', 'current push');
  runGit(directory, 'checkout', '-q', 'main');
  const foreignBaseTipSha = commitFile(directory, 'base', 'foreign\n', 'base tip');
  runGit(directory, 'merge', '--no-ff', 'pr-head', '-qm', 'synthetic merge ref');
  const mergeRefHeadSha = runGit(directory, 'rev-parse', 'HEAD');
  runGit(directory, 'checkout', '-q', '--detach', mergeRefHeadSha);
  return {
    directory,
    previousPushHeadSha,
    pullRequestHeadSha,
    foreignBaseTipSha,
    mergeRefHeadSha,
  };
};

const runCommitLintScript = (
  directory: string,
  eventBefore: string,
  prHeadSha: string,
): string[] => {
  const commitlintArgumentsPath = path.join(directory, 'commitlint-arguments');
  const commitlintPath = path.join(directory, 'commitlint');
  fs.writeFileSync(
    commitlintPath,
    '#!/bin/bash\nprintf \'%s\\n\' "$@" > "$COMMITLINT_ARGUMENTS_PATH"\n',
    { mode: 0o755 },
  );
  const result = spawnSync(
    'bash',
    [path.join(__dirname, '../../../scripts/pull-request-commit-lint.sh')],
    {
      cwd: directory,
      encoding: 'utf8',
      env: {
        ...process.env,
        EVENT_ACTION: 'synchronize',
        EVENT_BEFORE: eventBefore,
        DEFAULT_BRANCH_REF: 'main',
        PR_HEAD_SHA: prHeadSha,
        COMMITLINT_BIN: commitlintPath,
        COMMITLINT_CONFIG: path.join(directory, 'config.js'),
        COMMITLINT_ARGUMENTS_PATH: commitlintArgumentsPath,
      },
    },
  );
  expect(result.status).toBe(0);
  return fs.readFileSync(commitlintArgumentsPath, 'utf8').trim().split('\n');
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
      name: 'synchronize with an ancestor EVENT_BEFORE uses EVENT_BEFORE as start',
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
      fs.writeFileSync(path.join(temporaryDirectory, 'config.js'), 'module.exports = {};\n');
      const commitlintArgumentsPath = path.join(temporaryDirectory, 'arguments');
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
              : '';
      const prHeadSha =
        testCase.prHeadSha === 'existing' ? ancestorSha : testCase.prHeadSha === 'missing' ? 'not-a-commit' : '';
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
        `Computed commit-lint range start (--from): ${
          testCase.eventBefore === 'ancestor' ? ancestorSha : 'origin/main'
        }`,
      );
      expect(result.stdout).toContain(
        `Computed commit-lint range end (--to): ${
          testCase.prHeadSha === 'existing' ? ancestorSha : headSha
        }`,
      );
      expect(fs.readFileSync(commitlintArgumentsPath, 'utf8').trim().split('\n')).toEqual([
        `--from=${testCase.eventBefore === 'ancestor' ? ancestorSha : 'origin/main'}`,
        `--to=${testCase.prHeadSha === 'existing' ? ancestorSha : headSha}`,
        '--config',
        path.join(temporaryDirectory, 'config.js'),
      ]);
    } finally {
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });

  test('synchronize excludes a foreign commit that reached synthetic merge-ref HEAD through the base tip', () => {
    const fixture = createSyntheticMergeRefFixture();
    try {
      const argumentsPassed = runCommitLintScript(
        fixture.directory,
        fixture.previousPushHeadSha,
        fixture.pullRequestHeadSha,
      );
      expect(argumentsPassed[0]).toBe(`--from=${fixture.previousPushHeadSha}`);
      expect(argumentsPassed[1]).toBe(`--to=${fixture.pullRequestHeadSha}`);
      expect(
        runGit(
          fixture.directory,
          'rev-list',
          `${fixture.previousPushHeadSha}..${fixture.pullRequestHeadSha}`,
        ),
      ).not.toContain(fixture.foreignBaseTipSha);
    } finally {
      fs.rmSync(fixture.directory, { recursive: true, force: true });
    }
  });

  test.each([
    ['', 'empty'],
    ['not-a-commit', 'non-existent'],
  ])('synchronize with a %s PR head sha ends the range at HEAD', (prHeadSha) => {
    const fixture = createSyntheticMergeRefFixture();
    try {
      const argumentsPassed = runCommitLintScript(
        fixture.directory,
        fixture.previousPushHeadSha,
        prHeadSha,
      );
      expect(argumentsPassed[1]).toBe(`--to=${fixture.mergeRefHeadSha}`);
    } finally {
      fs.rmSync(fixture.directory, { recursive: true, force: true });
    }
  });
});
