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
  sinceRunNeedsPagination?: boolean;
  extraSuccessfulRunLines?: number;
  ghExitCode?: number;
  syncEntries?: string[];
  sinceRunHoursAgo?: number;
  repositories?: { name: string; hoursAgo: number; archived?: boolean }[];
  repositoryListExitCode?: number;
  repositoryListToken?: string;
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
    name: 'empty gh answer with only an older watched change distributes',
    event: 'schedule',
    weekday: '2',
    commits: [
      baseline,
      { hoursAgo: 48, files: ['renovate.json'] },
      { hoursAgo: 1, files: ['README.md'] },
    ],
    since: 'none',
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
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
    name: 'a repository created after the previous run distributes even without a watched change',
    event: 'schedule',
    weekday: '6',
    commits: [baseline, { hoursAgo: 30, files: ['src/app.ts'] }],
    since: 0,
    sinceRunHoursAgo: 24,
    repositories: [
      { name: 'old-repository', hoursAgo: 500 },
      { name: 'fresh-repository', hoursAgo: 6 },
    ],
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'a repository created before the previous run does not distribute',
    event: 'schedule',
    weekday: '6',
    commits: [baseline, { hoursAgo: 30, files: ['src/app.ts'] }],
    since: 0,
    sinceRunHoursAgo: 24,
    repositories: [{ name: 'created-before-previous-run', hoursAgo: 30 }],
    expectedStatus: 'success',
    expectedLine: 'distribute=false',
    ghCalled: true,
  },
  {
    name: 'an archived repository created after the previous run does not distribute',
    event: 'schedule',
    weekday: '6',
    commits: [baseline, { hoursAgo: 30, files: ['src/app.ts'] }],
    since: 0,
    sinceRunHoursAgo: 24,
    repositories: [{ name: 'fresh-archived', hoursAgo: 2, archived: true }],
    expectedStatus: 'success',
    expectedLine: 'distribute=false',
    ghCalled: true,
  },
  {
    name: 'without a previous run a repository created within 24 hours distributes',
    event: 'schedule',
    weekday: '2',
    commits: [baseline, { hoursAgo: 48, files: ['src/app.ts'] }],
    since: 'none',
    repositories: [{ name: 'fresh-repository', hoursAgo: 10 }],
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'without a previous run a repository older than 24 hours distributes',
    event: 'schedule',
    weekday: '2',
    commits: [baseline, { hoursAgo: 48, files: ['src/app.ts'] }],
    since: 'none',
    repositories: [{ name: 'older-repository', hoursAgo: 40 }],
    expectedStatus: 'success',
    expectedLine: 'distribute=true',
    ghCalled: true,
  },
  {
    name: 'a failing repository list fails without output',
    event: 'schedule',
    weekday: '2',
    commits: [baseline, { hoursAgo: 1, files: ['README.md'] }],
    since: 0,
    repositoryListExitCode: 1,
    expectedStatus: 'failure',
    ghCalled: true,
  },
  {
    name: 'a missing repository list token fails without output',
    event: 'schedule',
    weekday: '2',
    commits: [baseline, { hoursAgo: 1, files: ['README.md'] }],
    since: 0,
    repositoryListToken: '',
    expectedStatus: 'failure',
  },
  {
    name: 'a previous successful run beyond the first page of runs is still used',
    event: 'schedule',
    weekday: '2',
    commits: [baseline, { hoursAgo: 1, files: ['README.md'] }],
    since: 0,
    sinceRunNeedsPagination: true,
    expectedStatus: 'success',
    expectedLine: 'distribute=false',
    ghCalled: true,
  },
  {
    name: 'a long list of successful runs does not abort the gate',
    event: 'schedule',
    weekday: '2',
    commits: [baseline, { hoursAgo: 1, files: ['README.md'] }],
    since: 0,
    extraSuccessfulRunLines: 5000,
    expectedStatus: 'success',
    expectedLine: 'distribute=false',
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
    const sinceTime = new Date(
      Date.now() - (scenario.sinceRunHoursAgo ?? 24) * hourMilliseconds,
    ).toISOString();
    const runsFile = path.join(root, 'runs.json');
    const jobsDirectory = path.join(root, 'jobs');
    mkdirSync(jobsDirectory);
    const qualifyingRunId = 1;
    const qualifyingRun =
      scenario.since === 'none'
        ? []
        : [
            {
              id: qualifyingRunId,
              created_at: sinceTime,
              run_started_at: sinceTime,
              head_sha: sinceSha,
              conclusion: 'failure',
              status: 'completed',
            },
          ];
    const extraRuns = Array.from(
      { length: scenario.extraSuccessfulRunLines ?? 0 },
      (_, index) => ({
        id: index + 2,
        created_at: new Date(
          Date.now() - (48 + index) * hourMilliseconds,
        ).toISOString(),
        run_started_at: new Date(
          Date.now() - (48 + index) * hourMilliseconds,
        ).toISOString(),
        head_sha: sinceSha,
        conclusion: 'success',
        status: 'completed',
      }),
    );
    const paginationRuns = scenario.sinceRunNeedsPagination
      ? Array.from({ length: 100 }, (_, index) => ({
          id: index + 2,
          created_at: new Date(
            Date.now() - (2 + index / 100) * hourMilliseconds,
          ).toISOString(),
          run_started_at: new Date(
            Date.now() - (2 + index / 100) * hourMilliseconds,
          ).toISOString(),
          head_sha: sinceSha,
          conclusion: 'success',
          status: 'completed',
        }))
      : [];
    const runs = scenario.sinceRunNeedsPagination
      ? [...paginationRuns, ...qualifyingRun]
      : [...qualifyingRun, ...extraRuns];
    writeFileSync(runsFile, JSON.stringify({ workflow_runs: runs }));
    if (scenario.since !== 'none') {
      writeFileSync(
        path.join(jobsDirectory, `jobs-${qualifyingRunId}.json`),
        JSON.stringify({
          jobs: [
            { name: 'distribution-gate', conclusion: 'success' },
            { name: 'update-repos', conclusion: 'success' },
            { name: 'label-sync', conclusion: 'success' },
            { name: 'secrets-sync', conclusion: 'success' },
          ],
        }),
      );
    }
    for (const run of [...paginationRuns, ...extraRuns]) {
      writeFileSync(
        path.join(jobsDirectory, `jobs-${run.id}.json`),
        JSON.stringify({
          jobs: [{ name: 'distribution-gate', conclusion: 'failure' }],
        }),
      );
    }
    const stub = path.join(stubDirectory, 'gh');
    writeFileSync(
      stub,
      `#!/usr/bin/env bash
printf '%s\\n' "$@" >> "$GH_ARGS_FILE"
if [ "$1" = "repo" ]; then
  if [ "$GH_REPO_LIST_EXIT_CODE" != "0" ]; then
    echo "gh repo list failed" >&2
    exit "$GH_REPO_LIST_EXIT_CODE"
  fi
  printf '%s\\n' "$GH_REPO_LIST_JSON"
  exit 0
fi
if [ "$GH_EXIT_CODE" != "0" ]; then
  echo "gh failed" >&2
  exit "$GH_EXIT_CODE"
fi
expression="."
endpoint=""
previous=""
for argument in "$@"; do
  if [ "$previous" = "--jq" ]; then expression="$argument"; fi
  previous="$argument"
done
for argument in "$@"; do
  case "$argument" in
    repos/*) endpoint="$argument"; break ;;
  esac
done
case "$endpoint" in
  */actions/workflows/*/runs?event=schedule\\&per_page=100)
    jq -r "$expression" "$GH_RUNS_FILE"
    ;;
  */actions/runs/*/jobs?per_page=100)
    run_id="\${endpoint##*/actions/runs/}"
    run_id="\${run_id%%/*}"
    jq -r "$expression" "$GH_RUNS_DIR/jobs-$run_id.json"
    ;;
  *)
    printf 'Unexpected gh api endpoint: %s\\n' "$endpoint" >&2
    exit 1
    ;;
esac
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
        GH_RUNS_FILE: runsFile,
        GH_RUNS_DIR: jobsDirectory,
        GH_REPO_LIST_EXIT_CODE: String(scenario.repositoryListExitCode ?? 0),
        GH_REPO_LIST_JSON: JSON.stringify(
          (scenario.repositories ?? []).map((repo) => ({
            name: repo.name,
            isArchived: repo.archived ?? false,
            createdAt: new Date(
              Date.now() - repo.hoursAgo * hourMilliseconds,
            ).toISOString(),
          })),
        ),
        GATE_EVENT_NAME: scenario.event,
        GATE_REPOSITORY: 'owner/repository',
        GATE_REPOSITORY_LIST_TOKEN:
          scenario.repositoryListToken ?? 'list-token',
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
      expect(recorded).toContain('per_page=100');
      expect(recorded).not.toContain('status=');
      expect(recorded).toContain(
        'repos/owner/repository/actions/workflows/repositories-management.yml/runs',
      );
      if (scenario.expectedStatus === 'success' && scenario.since !== 'none') {
        expect(recorded).toContain('repo\nlist\nowner\n');
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

type DistributionJob = { name: string; conclusion: string };

type DistributionRun = {
  id: number;
  created_at: string;
  run_started_at: string;
  head_sha: string;
  conclusion: string;
  status: string;
};

type DistributionScenario = {
  name: string;
  runs: DistributionRun[];
  jobsByRun: Record<string, DistributionJob[]>;
  repositoryCreatedAt: string;
  expectedMessage: string;
};

const createDistributionJobs = (
  jobs: DistributionJob[],
): DistributionJob[] => jobs;

const distributionScenarios: DistributionScenario[] = [
  {
    name: 'the newest run is the baseline when its distribution jobs succeed despite a failed run conclusion',
    runs: [
      {
        id: 101,
        created_at: '2026-12-19T10:00:00Z',
        run_started_at: '2026-12-19T10:02:00Z',
        head_sha: 'BASELINE',
        conclusion: 'failure',
        status: 'completed',
      },
    ],
    jobsByRun: {
      101: createDistributionJobs([
        { name: 'distribution-gate', conclusion: 'success' },
        { name: 'update-repos', conclusion: 'success' },
        { name: 'label-sync', conclusion: 'skipped' },
        { name: 'secrets-sync', conclusion: 'success' },
        { name: 'repository-config', conclusion: 'failure' },
        {
          name: 'dependency-pull-request-approval',
          conclusion: 'failure',
        },
      ]),
    },
    repositoryCreatedAt: '2026-12-19T10:01:00Z',
    expectedMessage:
      'repository new-repository was created after 2026-12-19T10:00:00Z.',
  },
  {
    name: 'a newer run with a failed update-repos job is not the baseline',
    runs: [
      {
        id: 201,
        created_at: '2026-12-19T12:00:00Z',
        run_started_at: '2026-12-19T12:02:00Z',
        head_sha: 'NEWER',
        conclusion: 'success',
        status: 'completed',
      },
      {
        id: 202,
        created_at: '2026-12-18T12:00:00Z',
        run_started_at: '2026-12-18T12:02:00Z',
        head_sha: 'BASELINE',
        conclusion: 'failure',
        status: 'completed',
      },
    ],
    jobsByRun: {
      201: createDistributionJobs([
        { name: 'distribution-gate', conclusion: 'success' },
        { name: 'update-repos', conclusion: 'failure' },
        { name: 'label-sync', conclusion: 'success' },
        { name: 'secrets-sync', conclusion: 'success' },
      ]),
      202: createDistributionJobs([
        { name: 'distribution-gate', conclusion: 'success' },
        { name: 'update-repos', conclusion: 'success' },
        { name: 'label-sync', conclusion: 'success' },
        { name: 'secrets-sync', conclusion: 'skipped' },
      ]),
    },
    repositoryCreatedAt: '2026-12-18T12:01:00Z',
    expectedMessage:
      'repository new-repository was created after 2026-12-18T12:00:00Z.',
  },
];

test.each(distributionScenarios)('$name', (scenario) => {
  const root = mkdtempSync(path.join(tmpdir(), 'distribution-gate-runs-'));
  try {
    const repository = path.join(root, 'repository');
    const stubDirectory = path.join(root, 'bin');
    mkdirSync(repository);
    mkdirSync(stubDirectory);
    runGit(repository, ['init', '-q', '-b', 'main']);
    mkdirSync(path.dirname(path.join(repository, workflowRelativePath)), {
      recursive: true,
    });
    writeFileSync(
      path.join(repository, workflowRelativePath),
      workflowWithSyncList(['scripts/example-synced.sh']),
    );
    mkdirSync(path.dirname(path.join(repository, 'README.md')), {
      recursive: true,
    });
    writeFileSync(path.join(repository, 'README.md'), 'content\n');
    runGit(repository, ['add', '-A']);
    runGit(repository, ['commit', '-q', '-m', 'baseline']);

    const runsFile = path.join(root, 'runs.json');
    writeFileSync(
      runsFile,
      JSON.stringify({ workflow_runs: scenario.runs }),
    );
    for (const [runId, jobs] of Object.entries(scenario.jobsByRun)) {
      writeFileSync(
        path.join(root, `jobs-${runId}.json`),
        JSON.stringify({
          jobs,
        }),
      );
    }
    const repositoriesFile = path.join(root, 'repositories.json');
    writeFileSync(
      repositoriesFile,
      JSON.stringify([
        {
          name: 'new-repository',
          isArchived: false,
          createdAt: scenario.repositoryCreatedAt,
        },
      ]),
    );
    const argumentsFile = path.join(root, 'gh-args');
    const stub = path.join(stubDirectory, 'gh');
    writeFileSync(
      stub,
      `#!/usr/bin/env bash
printf '%s\\n' "$@" >> "$GH_ARGS_FILE"
if [ "$1" = "repo" ]; then
  cat "$GH_REPOSITORIES_FILE"
  exit 0
fi
expression="."
endpoint=""
previous=""
for argument in "$@"; do
  if [ "$previous" = "--jq" ]; then expression="$argument"; fi
  previous="$argument"
done
for argument in "$@"; do
  case "$argument" in
    repos/*) endpoint="$argument"; break ;;
  esac
done
case "$endpoint" in
  */actions/workflows/*/runs?event=schedule\\&per_page=100)
    jq -r "$expression" "$GH_RUNS_FILE"
    ;;
  */actions/runs/*/jobs?per_page=100)
    run_id="\${endpoint##*/actions/runs/}"
    run_id="\${run_id%%/*}"
    jq -r "$expression" "$GH_RUNS_DIR/jobs-$run_id.json"
    ;;
  *)
    printf 'Unexpected gh api endpoint: %s\\n' "$endpoint" >&2
    exit 1
    ;;
esac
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
        GH_RUNS_FILE: runsFile,
        GH_RUNS_DIR: root,
        GH_REPOSITORIES_FILE: repositoriesFile,
        GATE_EVENT_NAME: 'schedule',
        GATE_REPOSITORY: 'owner/repository',
        GATE_REPOSITORY_LIST_TOKEN: 'list-token',
        GATE_UTC_WEEKDAY: '2',
        GITHUB_OUTPUT: outputFile,
        GATE_WORKFLOW_FILE: workflowRelativePath,
      },
    });
    expect(result.status).toBe(0);
    expect(readFileSync(outputFile, 'utf8')).toBe('distribute=true\n');
    expect(result.stdout).toContain(scenario.expectedMessage);
    const recorded = readFileSync(argumentsFile, 'utf8');
    expect(recorded).toContain('event=schedule');
    expect(recorded).toContain('per_page=100');
    expect(recorded).not.toContain('status=');
    expect(recorded).toContain(
      'repos/owner/repository/actions/workflows/repositories-management.yml/runs',
    );
    for (const run of scenario.runs) {
      expect(recorded).toContain(
        `repos/owner/repository/actions/runs/${run.id}/jobs`,
      );
    }
    expect(recorded).toContain('repo\nlist\nowner\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
