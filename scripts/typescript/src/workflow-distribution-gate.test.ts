import { execFileSync, spawnSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/workflow-distribution-gate.sh',
);
const workflowRelativePath = '.github/workflows/repositories-management.yml';
const hourMilliseconds = 3600 * 1000;

const workflowWithSyncList = (entries: string[]): string =>
  [
    'name: Repositories Management',
    'jobs:',
    '  update-repos:',
    '    steps:',
    '      - run: |',
    '          FILES_TO_SYNC=(',
    ...entries.map((entry) => `            "${entry}"`),
    '          )',
    '',
  ].join('\n');

type CommitSpec = { hoursAgo: number; files: string[] };

type Scenario = {
  name: string;
  event: string;
  weekday?: string;
  commits: CommitSpec[];
  since: 'none' | 'unknown' | number;
  ghExitCode?: number;
  syncEntries?: string[];
  expectedStatus: 'success' | 'failure';
  expectedLine?: 'distribute=true' | 'distribute=false';
  ghCalled?: boolean;
};

const baseline: CommitSpec = {
  hoursAgo: 200,
  files: [
    workflowRelativePath,
    'README.md',
    'src/app.ts',
    'scripts/example-synced.sh',
  ],
};

const scenarios: Scenario[] = [
  {
    name: 'workflow_dispatch distributes',
    event: 'workflow_dispatch',
    weekday: '3',
    commits: [baseline],
    since: 'none',
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: false,
  },
  {
    name: 'schedule on Monday distributes without calling gh',
    event: 'schedule',
    weekday: '1',
    commits: [baseline, { hoursAgo: 1, files: ['README.md'] }],
    since: 1,
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: false,
  },
  {
    name: 'schedule on Tuesday with only an unrelated change does not distribute',
    event: 'schedule',
    weekday: '2',
    commits: [baseline, { hoursAgo: 30, files: ['src/app.ts'] }],
    since: 0,
    expectedStatus: 'success',
    expectedLine: 'distribute=false',
    ghCalled: true,
  },
  {
    name: 'nested workflow file change distributes',
    event: 'schedule',
    weekday: '3',
    commits: [
      baseline,
      { hoursAgo: 30, files: ['.github/workflows/nested/deep/other.yml'] },
    ],
    since: 0,
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'workflow file change directly under workflows distributes',
    event: 'schedule',
    weekday: '3',
    commits: [baseline, { hoursAgo: 30, files: ['.github/workflows/ci.yml'] }],
    since: 0,
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'dependabot.yml change distributes',
    event: 'schedule',
    weekday: '4',
    commits: [baseline, { hoursAgo: 30, files: ['.github/dependabot.yml'] }],
    since: 0,
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'labels.yaml change distributes',
    event: 'schedule',
    weekday: '4',
    commits: [baseline, { hoursAgo: 30, files: ['labels.yaml'] }],
    since: 0,
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'renovate.json change distributes',
    event: 'schedule',
    weekday: '5',
    commits: [baseline, { hoursAgo: 30, files: ['renovate.json'] }],
    since: 0,
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'a FILES_TO_SYNC path under scripts distributes',
    event: 'schedule',
    weekday: '6',
    commits: [baseline, { hoursAgo: 30, files: ['scripts/example-synced.sh'] }],
    since: 0,
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'a scripts path not listed in FILES_TO_SYNC does not distribute',
    event: 'schedule',
    weekday: '6',
    commits: [baseline, { hoursAgo: 30, files: ['scripts/not-synced.sh'] }],
    since: 0,
    expectedStatus: 'success',
    expectedLine: 'distribute=false',
    ghCalled: true,
  },
  {
    name: 'a watched change that exists only before the since SHA does not distribute',
    event: 'schedule',
    weekday: '7',
    commits: [
      baseline,
      { hoursAgo: 60, files: ['renovate.json'] },
      { hoursAgo: 30, files: ['.github/workflows/ci.yml'] },
      { hoursAgo: 2, files: ['README.md'] },
    ],
    since: 2,
    expectedStatus: 'success',
    expectedLine: 'distribute=false',
    ghCalled: true,
  },
  {
    name: 'a watched change after the since SHA distributes even when older ones exist',
    event: 'schedule',
    weekday: '7',
    commits: [
      baseline,
      { hoursAgo: 60, files: ['README.md'] },
      { hoursAgo: 2, files: ['labels.yaml'] },
    ],
    since: 1,
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'empty gh answer with a watched change inside 24 hours distributes',
    event: 'schedule',
    weekday: '2',
    commits: [
      baseline,
      { hoursAgo: 48, files: ['README.md'] },
      { hoursAgo: 1, files: ['renovate.json'] },
    ],
    since: 'none',
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'empty gh answer with only an older watched change does not distribute',
    event: 'schedule',
    weekday: '2',
    commits: [
      baseline,
      { hoursAgo: 48, files: ['renovate.json'] },
      { hoursAgo: 1, files: ['README.md'] },
    ],
    since: 'none',
    expectedStatus: 'success',
    expectedLine: 'distribute=false',
    ghCalled: true,
  },
  {
    name: 'empty gh answer with the whole history younger than 24 hours distributes',
    event: 'schedule',
    weekday: '2',
    commits: [
      { ...baseline, hoursAgo: 5 },
      { hoursAgo: 1, files: ['README.md'] },
    ],
    since: 'none',
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'a since SHA unknown to the local history distributes',
    event: 'schedule',
    weekday: '2',
    commits: [baseline, { hoursAgo: 1, files: ['README.md'] }],
    since: 'unknown',
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'an unknown event name fails without output',
    event: 'push',
    weekday: '2',
    commits: [baseline],
    since: 'none',
    expectedStatus: 'failure',
  },
  {
    name: 'an empty sync list fails without output',
    event: 'schedule',
    weekday: '2',
    commits: [baseline, { hoursAgo: 1, files: ['README.md'] }],
    since: 0,
    syncEntries: [],
    expectedStatus: 'failure',
  },
  {
    name: 'a failing gh call fails without output',
    event: 'schedule',
    weekday: '2',
    commits: [baseline, { hoursAgo: 1, files: ['README.md'] }],
    since: 0,
    ghExitCode: 1,
    expectedStatus: 'failure',
    ghCalled: true,
  },
];

const runGit = (
  directory: string,
  argumentsList: string[],
  commitDate?: string,
): string =>
  execFileSync('git', ['-c', 'commit.gpgsign=false', ...argumentsList], {
    cwd: directory,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_AUTHOR_NAME: 'Tester',
      GIT_AUTHOR_EMAIL: 'tester@example.com',
      GIT_COMMITTER_NAME: 'Tester',
      GIT_COMMITTER_EMAIL: 'tester@example.com',
      ...(commitDate
        ? { GIT_AUTHOR_DATE: commitDate, GIT_COMMITTER_DATE: commitDate }
        : {}),
    },
  }).trim();

test('the gate script exists', () => {
  expect(existsSync(scriptPath)).toBe(true);
});

test.each(scenarios)('$name', (scenario) => {
  expect(existsSync(scriptPath)).toBe(true);
  const root = mkdtempSync(path.join(tmpdir(), 'distribution-gate-'));
  try {
    const repository = path.join(root, 'repository');
    const stubDirectory = path.join(root, 'bin');
    mkdirSync(repository);
    mkdirSync(stubDirectory);
    runGit(repository, ['init', '-q', '-b', 'main']);
    const syncEntries = scenario.syncEntries ?? [
      'scripts/example-synced.sh',
      '.github/dependabot.yml',
    ];
    const shas: string[] = [];
    scenario.commits.forEach((commit, index) => {
      commit.files.forEach((file) => {
        const target = path.join(repository, file);
        mkdirSync(path.dirname(target), { recursive: true });
        const content =
          file === workflowRelativePath
            ? workflowWithSyncList(syncEntries)
            : `content ${index} ${file}\n`;
        writeFileSync(target, content);
      });
      runGit(repository, ['add', '-A']);
      const date = new Date(
        Date.now() - commit.hoursAgo * hourMilliseconds,
      ).toISOString();
      runGit(repository, ['commit', '-q', '-m', `commit ${index}`], date);
      shas.push(runGit(repository, ['rev-parse', 'HEAD']));
    });
    const sinceSha =
      scenario.since === 'none'
        ? ''
        : scenario.since === 'unknown'
          ? '0123456789abcdef0123456789abcdef01234567'
          : shas[scenario.since];
    const argumentsFile = path.join(root, 'gh-args');
    const stub = path.join(stubDirectory, 'gh');
    writeFileSync(
      stub,
      `#!/usr/bin/env bash
printf '%s\\n' "$@" >> "$GH_ARGS_FILE"
if [ "$GH_EXIT_CODE" != "0" ]; then
  echo "gh failed" >&2
  exit "$GH_EXIT_CODE"
fi
if [ -n "$GH_SINCE_SHA" ]; then
  printf '%s\\n' "$GH_SINCE_SHA"
fi
`,
      { mode: 0o755 },
    );
    const outputFile = path.join(root, 'github-output');
    writeFileSync(outputFile, '');
    const result = spawnSync('bash', [scriptPath], {
      cwd: repository,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${stubDirectory}:${process.env.PATH ?? ''}`,
        GH_ARGS_FILE: argumentsFile,
        GH_EXIT_CODE: String(scenario.ghExitCode ?? 0),
        GH_SINCE_SHA: sinceSha,
        GATE_EVENT_NAME: scenario.event,
        GATE_REPOSITORY: 'owner/repository',
        GITHUB_OUTPUT: outputFile,
        ...(scenario.weekday ? { GATE_UTC_WEEKDAY: scenario.weekday } : {}),
        GATE_WORKFLOW_FILE: workflowRelativePath,
      },
    });
    if (scenario.expectedStatus === 'success') {
      expect(result.status).toBe(0);
      expect(readFileSync(outputFile, 'utf8')).toBe(
        `${scenario.expectedLine}\n`,
      );
      expect(result.stdout.trim().length).toBeGreaterThan(0);
    } else {
      expect(result.status).not.toBe(0);
      expect(result.status).not.toBe(127);
      expect(readFileSync(outputFile, 'utf8')).toBe('');
      expect(result.stderr.trim().length).toBeGreaterThan(0);
    }
    if (scenario.ghCalled !== undefined) {
      expect(existsSync(argumentsFile)).toBe(scenario.ghCalled);
    }
    if (scenario.ghCalled) {
      const recorded = readFileSync(argumentsFile, 'utf8');
      expect(recorded).toContain('event=schedule');
      expect(recorded).toContain('status=success');
      expect(recorded).toContain(
        'repos/owner/repository/actions/workflows/repositories-management.yml/runs',
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
