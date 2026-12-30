import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const organizationName = 'HiromiShikata';
const ownerToken = 'owner-token';
const appToken = 'app-token';
const botLogin = 'hs-bot-gh-app[bot]';
const headRefPrefix = 'project-common/update-common-files-';
const repositoryRoot = path.resolve(__dirname, '../../..');
const scriptPath = path.join(
  repositoryRoot,
  'scripts/dependency-pull-request-approval.sh',
);
const jestTimeoutMilliseconds = 60000;

type CheckRunEntry = { name: string; status: string; conclusion: string };

type PullRequestInput = {
  number: number;
  login?: string;
  headRef?: string;
  headRepository?: string;
  checkRuns?: CheckRunEntry[];
};

type RepositoryInput = {
  name: string;
  isArchived?: boolean;
  pullRequests?: PullRequestInput[];
  listFails?: boolean;
};

type StepRunResult = {
  status: number | null;
  output: string;
  log: string[];
  durationSeconds: number;
};

const successfulCheckRuns: CheckRunEntry[] = [
  { name: 'test', status: 'completed', conclusion: 'success' },
  { name: 'format', status: 'completed', conclusion: 'success' },
];

const pullRequestUrl = (repository: string, number: number): string =>
  `https://github.com/${organizationName}/${repository}/pull/${number}`;

const headShaOf = (url: string): string =>
  url
    .slice(`https://github.com/${organizationName}/`.length)
    .replace('/pull/', '-sha-');

const buildFixture = (
  repositories: RepositoryInput[],
): {
  repositories: { name: string; isArchived: boolean }[];
  pulls: Record<string, unknown[]>;
  checkRuns: Record<string, CheckRunEntry[]>;
  listFails: string[];
} => {
  const pulls: Record<string, unknown[]> = {};
  const checkRuns: Record<string, CheckRunEntry[]> = {};
  const listFails: string[] = [];
  for (const repository of repositories) {
    if (repository.listFails === true) {
      listFails.push(repository.name);
    }
    pulls[repository.name] = (repository.pullRequests ?? []).map(
      (pullRequest) => {
        const sha = `${repository.name}-sha-${pullRequest.number}`;
        checkRuns[sha] = pullRequest.checkRuns ?? successfulCheckRuns;
        return {
          number: pullRequest.number,
          html_url: pullRequestUrl(repository.name, pullRequest.number),
          user: { login: pullRequest.login ?? botLogin },
          head: {
            ref: pullRequest.headRef ?? `${headRefPrefix}20260101000000`,
            sha,
            repo: {
              full_name:
                pullRequest.headRepository ??
                `${organizationName}/${repository.name}`,
            },
          },
        };
      },
    );
  }
  return {
    repositories: repositories.map((repository) => ({
      name: repository.name,
      isArchived: repository.isArchived === true,
    })),
    pulls,
    checkRuns,
    listFails,
  };
};

const ghStubLines: string[] = [
  '#!/usr/bin/env bash',
  'set -uo pipefail',
  'who=app',
  'if [ "${GH_TOKEN:-}" = "$STUB_OWNER_TOKEN" ]; then who=owner; fi',
  'if [ "${1:-}" = "repo" ] && [ "${2:-}" = "list" ]; then',
  '  echo "CALL $who repo-list" >> "$STUB_LOG"',
  '  if [ -n "${STUB_REPOSITORY_LIST_FAILS:-}" ]; then echo "repository list failed" >&2; exit 1; fi',
  '  jq -c ".repositories" "$STUB_FIXTURE"',
  '  exit $?',
  'fi',
  'if [ "${1:-}" = "api" ]; then',
  '  endpoint="${2:-}"',
  '  echo "CALL $who $endpoint" >> "$STUB_LOG"',
  '  jq_expression=""; previous=""',
  '  for argument in "$@"; do',
  '    if [ "$previous" = "--jq" ]; then jq_expression="$argument"; fi',
  '    previous="$argument"',
  '  done',
  '  case "$endpoint" in',
  '    repos/*/pulls\\?*)',
  '      repository=$(echo "$endpoint" | cut -d/ -f3)',
  '      if jq -r ".listFails[]" "$STUB_FIXTURE" | grep -qx "$repository"; then echo "pull request list failed" >&2; exit 1; fi',
  '      raw=$(jq -c --arg r "$repository" \'.pulls[$r] // []\' "$STUB_FIXTURE")',
  '      ;;',
  '    repos/*/pulls/*)',
  '      repository=$(echo "$endpoint" | cut -d/ -f3)',
  '      number=$(echo "$endpoint" | cut -d/ -f5)',
  '      raw=$(jq -c --arg r "$repository" --argjson n "$number" \'{head: (.pulls[$r] // [] | map(select(.number == $n)) | .[0].head)}\' "$STUB_FIXTURE")',
  '      if [ -n "${STUB_MOVED_HEAD_URLS:-}" ] && [ "$(grep -c -F "CALL app $endpoint" "$STUB_LOG")" -ge 2 ] && [[ " $STUB_MOVED_HEAD_URLS " == *" https://github.com/HiromiShikata/$repository/pull/$number "* ]]; then raw=$(printf "%s" "$raw" | jq -c --arg m -moved \'.head.sha += $m\'); fi',
  '      ;;',
  '    repos/*/commits/*/check-runs*)',
  '      sha=$(echo "$endpoint" | cut -d/ -f5)',
  '      raw=$(jq -c --arg s "$sha" \'{check_runs: (.checkRuns[$s] // [])}\' "$STUB_FIXTURE")',
  '      ;;',
  '    *) echo "unexpected gh api call: $endpoint" >&2; exit 1 ;;',
  '  esac',
  '  if [ -n "$jq_expression" ]; then printf "%s" "$raw" | jq -r "$jq_expression"; else printf "%s" "$raw"; fi',
  '  exit $?',
  'fi',
  'if [ "${1:-}" = "pr" ]; then',
  '  url="${!#}"',
  '  echo "START $EPOCHREALTIME $who $*" >> "$STUB_LOG"',
  '  sleep "${STUB_WRITE_LATENCY:-0}"',
  '  status=0',
  '  for argument in "$@"; do',
  '    if [ "$argument" = "--auto" ]; then',
  '      for refused in ${STUB_AUTO_REFUSED_URLS:-}; do',
  '        if [ "$refused" = "$url" ]; then status=1; fi',
  '      done',
  '    fi',
  '  done',
  '  if [ "${2:-}" = "review" ]; then',
  '    for refused in ${STUB_REFUSED_APPROVAL_URLS:-}; do',
  '      if [ "$refused" = "$url" ]; then status=1; fi',
  '    done',
  '  fi',
  '  if [ "${2:-}" = "merge" ]; then',
  '    for refused in ${STUB_REFUSED_MERGE_URLS:-}; do',
  '      if [ "$refused" = "$url" ]; then status=1; fi',
  '    done',
  '  fi',
  '  echo "END $EPOCHREALTIME $who $*" >> "$STUB_LOG"',
  '  exit $status',
  'fi',
  'echo "unexpected gh invocation: $*" >&2',
  'exit 1',
];

const runScript = (
  repositories: RepositoryInput[],
  environment: Record<string, string> = {},
): StepRunResult => {
  const workingDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'dependency-pull-request-approval-'),
  );
  const binaryDirectory = path.join(workingDirectory, 'bin');
  fs.mkdirSync(binaryDirectory);
  fs.writeFileSync(
    path.join(binaryDirectory, 'gh'),
    ghStubLines.join('\n') + '\n',
    { mode: 0o755 },
  );
  const fixturePath = path.join(workingDirectory, 'fixture.json');
  fs.writeFileSync(fixturePath, JSON.stringify(buildFixture(repositories)));
  const logPath = path.join(workingDirectory, 'gh.log');
  fs.writeFileSync(logPath, '');
  const started = Date.now();
  const execution = spawnSync('bash', [scriptPath, organizationName], {
    cwd: workingDirectory,
    encoding: 'utf8',
    timeout: 120000,
    env: {
      ...process.env,
      PATH: `${binaryDirectory}:${process.env.PATH ?? ''}`,
      GH_TOKEN: appToken,
      GH_APP_TOKEN: appToken,
      GH_OWNER_TOKEN: ownerToken,
      STUB_OWNER_TOKEN: ownerToken,
      STUB_LOG: logPath,
      STUB_FIXTURE: fixturePath,
      STUB_WRITE_LATENCY: '0',
      STUB_AUTO_REFUSED_URLS: '',
      STUB_REFUSED_APPROVAL_URLS: '',
      ...environment,
    },
  });
  const log = fs
    .readFileSync(logPath, 'utf8')
    .split('\n')
    .filter((line) => line !== '');
  fs.rmSync(workingDirectory, { recursive: true, force: true });
  return {
    status: execution.status,
    output: `${execution.stdout}${execution.stderr}`,
    log,
    durationSeconds: (Date.now() - started) / 1000,
  };
};

const writeCalls = (log: string[]): string[] =>
  log
    .filter((line) => line.startsWith('START '))
    .map((line) => line.split(' ').slice(2).join(' '));

const writeStartTimes = (log: string[]): number[] =>
  log
    .filter((line) => line.startsWith('START '))
    .map((line) => Number(line.split(' ')[1]));

type CompletedCall = { key: string; start: number; end: number };

const completedWriteCalls = (log: string[]): CompletedCall[] => {
  const starts = new Map<string, number>();
  const calls: CompletedCall[] = [];
  for (const line of log) {
    const [kind, epoch, ...rest] = line.split(' ');
    const key = rest.join(' ');
    if (kind === 'START') {
      starts.set(key, Number(epoch));
    }
    if (kind === 'END') {
      calls.push({
        key,
        start: starts.get(key) ?? Number.NaN,
        end: Number(epoch),
      });
    }
  }
  return calls;
};

const ownerCallsFor = (log: string[], url: string): string[] =>
  writeCalls(log).filter(
    (call) => call.startsWith('owner ') && call.includes(` ${url}`),
  );

describe('dependency pull request approval script', () => {
  test(
    'approves and merges each eligible pull request with two owner-token calls, after reading its head and check runs',
    () => {
      const result = runScript([
        {
          name: 'repository-a',
          pullRequests: [{ number: 1 }, { number: 2 }],
        },
        { name: 'repository-b', pullRequests: [{ number: 3 }] },
      ]);

      expect(result.status).toBe(0);
      expect([...writeCalls(result.log)].sort()).toEqual(
        [
          pullRequestUrl('repository-a', 1),
          pullRequestUrl('repository-a', 2),
          pullRequestUrl('repository-b', 3),
        ]
          .flatMap((url) => [
            `owner pr review --approve ${url}`,
            `owner pr merge --squash --match-head-commit ${headShaOf(url)} ${url}`,
          ])
          .sort(),
      );
      for (const url of [
        pullRequestUrl('repository-a', 1),
        pullRequestUrl('repository-a', 2),
        pullRequestUrl('repository-b', 3),
      ]) {
        expect(ownerCallsFor(result.log, url)).toHaveLength(2);
      }
      const callIndex = (endpoint: string): number =>
        result.log.findIndex((line) => line === `CALL app ${endpoint}`);
      const headRead = callIndex(
        `repos/${organizationName}/repository-a/pulls/1`,
      );
      const checkRead = callIndex(
        `repos/${organizationName}/repository-a/commits/repository-a-sha-1/check-runs?per_page=100`,
      );
      const approval = result.log.findIndex(
        (line) =>
          line.startsWith(`START `) &&
          line.endsWith(
            `owner pr review --approve ${pullRequestUrl('repository-a', 1)}`,
          ),
      );
      expect(headRead).toBeGreaterThanOrEqual(0);
      expect(checkRead).toBeGreaterThan(headRead);
      expect(approval).toBeGreaterThan(checkRead);
      const merge = result.log.findIndex(
        (line) =>
          line.startsWith('START ') &&
          line.endsWith(
            `owner pr merge --squash --match-head-commit ${headShaOf(pullRequestUrl('repository-a', 1))} ${pullRequestUrl('repository-a', 1)}`,
          ),
      );
      expect(merge).toBeGreaterThan(approval);
    },
    jestTimeoutMilliseconds,
  );

  test(
    'does not retry a failed merge with a second owner-token write',
    () => {
      const refusedUrl = pullRequestUrl('repository-a', 2);
      const result = runScript(
        [
          {
            name: 'repository-a',
            pullRequests: [{ number: 1 }, { number: 2 }],
          },
        ],
        { STUB_REFUSED_MERGE_URLS: refusedUrl },
      );

      expect(result.status).toBe(1);
      expect(result.output).toContain(`Warning: Failed to merge ${refusedUrl}`);
      expect(ownerCallsFor(result.log, refusedUrl)).toEqual([
        `owner pr review --approve ${refusedUrl}`,
        `owner pr merge --squash --match-head-commit ${headShaOf(refusedUrl)} ${refusedUrl}`,
      ]);
      expect(
        ownerCallsFor(result.log, pullRequestUrl('repository-a', 1)),
      ).toHaveLength(2);
    },
    jestTimeoutMilliseconds,
  );

  test(
    'starts consecutive writes at least the configured interval apart',
    () => {
      const interval = 1;
      const result = runScript(
        [
          {
            name: 'repository-a',
            pullRequests: [{ number: 1 }, { number: 2 }],
          },
          {
            name: 'repository-b',
            pullRequests: [{ number: 3 }, { number: 4 }],
          },
        ],
        { DPRA_WRITE_INTERVAL_SECONDS: String(interval) },
      );

      expect(result.status).toBe(0);
      const starts = writeStartTimes(result.log).sort((a, b) => a - b);
      expect(starts).toHaveLength(8);
      for (let index = 1; index < starts.length; index++) {
        expect(starts[index] - starts[index - 1]).toBeGreaterThanOrEqual(
          interval - 0.35,
        );
      }
    },
    jestTimeoutMilliseconds,
  );

  test(
    'runs no more write calls at once than the configured write worker count',
    () => {
      const result = runScript(
        [
          { name: 'repository-a', pullRequests: [{ number: 1 }] },
          { name: 'repository-b', pullRequests: [{ number: 2 }] },
          { name: 'repository-c', pullRequests: [{ number: 3 }] },
        ],
        {
          DPRA_WRITE_WORKERS: '2',
          DPRA_WRITE_INTERVAL_SECONDS: '0.05',
          STUB_WRITE_LATENCY: '0.5',
        },
      );

      expect(result.status).toBe(0);
      const calls = completedWriteCalls(result.log);
      expect(calls).toHaveLength(6);
      const maximumInFlight = Math.max(
        ...calls.map(
          (call) =>
            calls.filter(
              (other) => other.start <= call.start && call.start < other.end,
            ).length,
        ),
      );
      expect(maximumInFlight).toBeLessThanOrEqual(2);
    },
    jestTimeoutMilliseconds,
  );

  test(
    'reports a repository whose pull request list fails and still processes the other repositories',
    () => {
      const result = runScript([
        {
          name: 'repository-a',
          listFails: true,
          pullRequests: [{ number: 1 }],
        },
        { name: 'repository-b', pullRequests: [{ number: 2 }] },
      ]);

      expect(result.status).toBe(1);
      expect(result.output).toContain(
        `Warning: Failed to list open pull requests for ${organizationName}/repository-a`,
      );
      expect(writeCalls(result.log)).toEqual([
        `owner pr review --approve ${pullRequestUrl('repository-b', 2)}`,
        `owner pr merge --squash --match-head-commit ${headShaOf(pullRequestUrl('repository-b', 2))} ${pullRequestUrl('repository-b', 2)}`,
      ]);
    },
    jestTimeoutMilliseconds,
  );

  test(
    'exits with a failure when an approval is refused, and still merges the other pull requests',
    () => {
      const refusedUrl = pullRequestUrl('repository-a', 1);
      const result = runScript(
        [
          {
            name: 'repository-a',
            pullRequests: [{ number: 1 }, { number: 2 }],
          },
        ],
        { STUB_REFUSED_APPROVAL_URLS: refusedUrl },
      );

      expect(result.status).toBe(1);
      expect(result.output).toContain(
        `Warning: Failed to approve ${refusedUrl}`,
      );
      expect(ownerCallsFor(result.log, refusedUrl)).toEqual([
        `owner pr review --approve ${refusedUrl}`,
        `owner pr merge --squash --match-head-commit ${headShaOf(refusedUrl)} ${refusedUrl}`,
      ]);
      expect(
        ownerCallsFor(result.log, pullRequestUrl('repository-a', 2)),
      ).toEqual([
        `owner pr review --approve ${pullRequestUrl('repository-a', 2)}`,
        `owner pr merge --squash --match-head-commit ${headShaOf(pullRequestUrl('repository-a', 2))} ${pullRequestUrl('repository-a', 2)}`,
      ]);
    },
    jestTimeoutMilliseconds,
  );

  test(
    'approves and merges every pull request of 75 repositories with one pull request each, with the writes spaced by the interval',
    () => {
      const repositories: RepositoryInput[] = Array.from(
        { length: 75 },
        (_, index) => ({
          name: `repository-${String(index + 1).padStart(2, '0')}`,
          pullRequests: [{ number: index + 1 }],
        }),
      );
      const interval = 0.1;
      const result = runScript(repositories, {
        DPRA_WRITE_INTERVAL_SECONDS: String(interval),
        STUB_WRITE_LATENCY: '0.01',
      });

      expect(result.status).toBe(0);
      expect(completedWriteCalls(result.log)).toHaveLength(150);
      expect(result.durationSeconds).toBeGreaterThanOrEqual(149 * interval);
    },
    jestTimeoutMilliseconds,
  );

  test('keeps 150 writes at the default write interval, plus the setup time, inside the 420 second job limit', () => {
    const script = fs.readFileSync(scriptPath, 'utf8');
    const defaultInterval = Number(
      script.match(/DPRA_WRITE_INTERVAL_SECONDS:-([0-9.]+)/)?.[1],
    );
    const writesForSeventyFiveRepositories = 150;
    const setupSeconds = 9;
    const jobLimitSeconds = 420;

    expect(defaultInterval).toBeGreaterThan(0);
    expect(
      defaultInterval * writesForSeventyFiveRepositories + setupSeconds,
    ).toBeLessThanOrEqual(jobLimitSeconds);
  });

  test(
    'neither approves nor merges a pull request whose head moved after its check',
    () => {
      const movedUrl = pullRequestUrl('repository-a', 1);
      const result = runScript(
        [{ name: 'repository-a', pullRequests: [{ number: 1 }] }],
        { STUB_MOVED_HEAD_URLS: movedUrl },
      );

      expect(result.status).toBe(1);
      expect(result.output).toContain(
        `Skipping ${movedUrl} because its head moved`,
      );
      expect(ownerCallsFor(result.log, movedUrl)).toEqual([]);
    },
    jestTimeoutMilliseconds,
  );

  test(
    'stops with a failure when the repository list cannot be read',
    () => {
      const result = runScript(
        [{ name: 'repository-a', pullRequests: [{ number: 1 }] }],
        { STUB_REPOSITORY_LIST_FAILS: '1' },
      );

      expect(result.status).not.toBe(0);
      expect(result.output).toContain(
        `Failed to list repositories in ${organizationName}`,
      );
      expect(writeCalls(result.log)).toEqual([]);
    },
    jestTimeoutMilliseconds,
  );

  test(
    'leaves archived repositories and bot branches outside the sync prefix untouched',
    () => {
      const result = runScript([
        {
          name: 'archived-repository',
          isArchived: true,
          pullRequests: [{ number: 1 }],
        },
        {
          name: 'repository-a',
          pullRequests: [
            { number: 2, login: 'dependabot[bot]' },
            { number: 3, headRef: 'feature-branch' },
            { number: 4, headRepository: 'someone/fork' },
            { number: 5, checkRuns: [] },
          ],
        },
      ]);

      expect(result.status).toBe(0);
      expect(writeCalls(result.log)).toEqual([]);
    },
    jestTimeoutMilliseconds,
  );

  test.each([
    {
      name: 'pending',
      checkRuns: [{ name: 'test', status: 'in_progress', conclusion: '' }],
    },
    {
      name: 'failing',
      checkRuns: [{ name: 'test', status: 'completed', conclusion: 'failure' }],
    },
    { name: 'nochecks', checkRuns: [] },
  ])(
    'skips a pull request whose check state is $name without approval or merge',
    ({ name, checkRuns }) => {
      const url = pullRequestUrl('repository-a', 1);
      const result = runScript([
        { name: 'repository-a', pullRequests: [{ number: 1, checkRuns }] },
      ]);

      expect(result.status).toBe(0);
      expect(result.output).toContain(
        `Skipping ${url} because its check state is ${name}`,
      );
      expect(ownerCallsFor(result.log, url)).toEqual([]);
    },
    jestTimeoutMilliseconds,
  );
});
