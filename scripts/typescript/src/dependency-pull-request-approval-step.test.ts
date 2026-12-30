import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const workflowPath = path.join(
  __dirname,
  '../../../.github/workflows/repositories-management.yml',
);
const workflowContent = fs.readFileSync(workflowPath, 'utf8');

const stepName = 'Approve dependency update pull requests';
const organizationName = 'HiromiShikata';
const stepKeyIndentation = 8;
const scriptIndentation = 10;

const extractRunScript = (): string => {
  const stepStart = workflowContent.indexOf(`- name: ${stepName}`);
  if (stepStart === -1) {
    throw new Error(`the workflow declares no step named ${stepName}`);
  }
  const lines = workflowContent.slice(stepStart).split('\n');
  const runLineIndex = lines.findIndex((line) => /^\s*run: \|\s*$/.test(line));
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
  return scriptLines
    .join('\n')
    .replace(/\$\{\{ env\.ORG_NAME \}\}/g, organizationName);
};

type RepositoryListEntry = { name: string; isArchived: boolean };

type CheckRunEntry = {
  name: string;
  status: string;
  conclusion: string | null;
};

type PullRequestEntry = {
  number: number;
  login: string;
  headRef: string;
  headRepositoryFullName?: string;
  checkRuns: CheckRunEntry[];
  checkRunPages?: CheckRunEntry[][];
};

const ghStubSource = `#!/usr/bin/env bash
set -uo pipefail
printf '%s\\n' "$*" >> "$STUB_GH_LOG"
if [ "\${1:-}" = "repo" ] && [ "\${2:-}" = "list" ]; then
  cat "$STUB_REPOSITORY_LIST_JSON"
  exit 0
fi
if [ "\${1:-}" = "api" ]; then
  endpoint="\${2:-}"
  jq_expression=""
  previous=""
  for argument in "$@"; do
    if [ "$previous" = "--jq" ]; then
      jq_expression="$argument"
    fi
    previous="$argument"
  done
  repository="$(printf '%s' "$endpoint" | sed -E 's#^repos/[^/]+/([^/]+)/.*#\\1#')"
  case "$endpoint" in
    */check-runs*)
      pull_request_number="$(printf '%s' "$endpoint" | sed -E 's#.*/commits/[^/]*-pull-request-([0-9]+)/check-runs.*#\\1#')"
      jq -c --arg repository "$repository" --argjson number "$pull_request_number" \\
        '((.[$repository] // []) | map(select(.number == $number)) | .[0] // {}) as $pull_request | (($pull_request.checkRunPages // [$pull_request.checkRuns // []])[] | {check_runs: .})' \\
        "$STUB_OPEN_PULL_REQUESTS_JSON"
      exit 0
      ;;
    */pulls/*)
      pull_request_number="$(printf '%s' "$endpoint" | sed -E 's#.*/pulls/([0-9]+)$#\\1#')"
      jq -c --arg repository "$repository" --argjson number "$pull_request_number" \\
        '{head: {sha: ($repository + "-pull-request-" + ($number | tostring))}}' \\
        "$STUB_OPEN_PULL_REQUESTS_JSON" | jq -r "$jq_expression"
      exit 0
      ;;
    */pulls*)
      jq -c --arg repository "$repository" --arg organization "$STUB_ORGANIZATION_NAME" \\
        '(.[$repository] // []) | map({number: .number, user: {login: .login}, head: {ref: .headRef, sha: ($repository + "-pull-request-" + (.number | tostring)), repo: {full_name: (.headRepositoryFullName // ($organization + "/" + $repository))}}, html_url: ("https://github.com/" + $organization + "/" + $repository + "/pull/" + (.number | tostring))})' \\
        "$STUB_OPEN_PULL_REQUESTS_JSON" | jq -r "$jq_expression"
      exit 0
      ;;
  esac
fi
if [ "\${1:-}" = "pr" ]; then
  if [ "\${2:-}" = "merge" ]; then
    for refused in $STUB_MERGE_REFUSED_URLS; do
      if [ "$refused" = "\${!#}" ]; then
        echo "failed to merge pull request" >&2
        exit 1
      fi
    done
  fi
  exit 0
fi
echo "unexpected gh invocation: $*" >&2
exit 1
`;

type StepRunResult = { status: number | null; output: string; log: string[] };

const successfulCheckRuns: CheckRunEntry[] = [
  { name: 'test', status: 'completed', conclusion: 'success' },
  { name: 'format', status: 'completed', conclusion: 'success' },
];

const runStep = (
  repositories: RepositoryListEntry[],
  openPullRequests: Record<string, PullRequestEntry[]>,
  mergeRefusedUrls: string[] = [],
): StepRunResult => {
  const workingDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'dependency-pull-request-approval-'),
  );
  const repositoryRoot = path.resolve(__dirname, '../../..');
  const binaryDirectory = path.join(workingDirectory, 'bin');
  fs.mkdirSync(binaryDirectory);
  fs.writeFileSync(path.join(binaryDirectory, 'gh'), ghStubSource, {
    mode: 0o755,
  });
  const repositoryListPath = path.join(workingDirectory, 'repositories.json');
  fs.writeFileSync(repositoryListPath, JSON.stringify(repositories));
  const openPullRequestsPath = path.join(
    workingDirectory,
    'pull-requests.json',
  );
  fs.writeFileSync(openPullRequestsPath, JSON.stringify(openPullRequests));
  const logPath = path.join(workingDirectory, 'gh.log');
  fs.writeFileSync(logPath, '');
  const execution = spawnSync('bash', ['-c', extractRunScript()], {
    cwd: workingDirectory,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${binaryDirectory}:${process.env.PATH ?? ''}`,
      STUB_GH_LOG: logPath,
      STUB_REPOSITORY_LIST_JSON: repositoryListPath,
      STUB_OPEN_PULL_REQUESTS_JSON: openPullRequestsPath,
      STUB_ORGANIZATION_NAME: organizationName,
      STUB_MERGE_REFUSED_URLS: mergeRefusedUrls.join(' '),
      GITHUB_WORKSPACE: repositoryRoot,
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
  };
};

const pullRequestUrl = (
  repository: string,
  pullRequestNumber: number,
): string =>
  `https://github.com/${organizationName}/${repository}/pull/${pullRequestNumber}`;

describe('repositories-management dependency pull request approval step', () => {
  const repositories: RepositoryListEntry[] = [
    { name: 'active-repository', isArchived: false },
    { name: 'archived-repository', isArchived: true },
  ];
  const openPullRequests: Record<string, PullRequestEntry[]> = {
    'active-repository': [
      {
        number: 11,
        login: 'dependabot[bot]',
        headRef: 'dependabot/npm_and_yarn/undici-7.29.0',
        checkRuns: successfulCheckRuns,
      },
      {
        number: 12,
        login: 'renovate[bot]',
        headRef: 'renovate/eslint',
        checkRuns: successfulCheckRuns,
      },
      {
        number: 13,
        login: 'HiromiShikata',
        headRef: 'feature-branch',
        checkRuns: successfulCheckRuns,
      },
      {
        number: 14,
        login: 'dependabot[bot]',
        headRef: 'dependabot/npm_and_yarn/jest-30.0.0',
        checkRuns: [
          { name: 'test', status: 'completed', conclusion: 'failure' },
          { name: 'format', status: 'completed', conclusion: 'success' },
        ],
      },
      {
        number: 15,
        login: 'dependabot[bot]',
        headRef: 'dependabot/npm_and_yarn/lodash-4.17.21',
        checkRuns: [],
      },
      {
        number: 16,
        login: 'hs-bot-gh-app[bot]',
        headRef: 'project-common/update-common-files-20260814042431',
        checkRuns: successfulCheckRuns,
      },
      {
        number: 17,
        login: 'hs-bot-gh-app[bot]',
        headRef: 'i123',
        checkRuns: successfulCheckRuns,
      },
      {
        number: 18,
        login: 'dependabot[bot]',
        headRef: 'project-common/update-common-files-20260901000000',
        checkRuns: successfulCheckRuns,
      },
    ],
    'archived-repository': [
      {
        number: 21,
        login: 'dependabot[bot]',
        headRef: 'dependabot/npm_and_yarn/undici-7.29.0',
        checkRuns: successfulCheckRuns,
      },
    ],
  };

  test('no longer approves a dependabot or renovate pull request whose head ref is not a common file sync branch', () => {
    const result = runStep(repositories, openPullRequests);
    expect(result.output).not.toContain('unexpected gh invocation');
    expect(result.status).toBe(0);
    expect(
      result.log.filter(
        (line) =>
          line.startsWith('pr ') &&
          (line.includes(pullRequestUrl('active-repository', 11)) ||
            line.includes(pullRequestUrl('active-repository', 12))),
      ).length,
    ).toBe(0);
  });

  test('leaves a common file sync branch pull request authored by a login other than the sync bot untouched', () => {
    const result = runStep(repositories, openPullRequests);
    expect(
      result.log.filter(
        (line) =>
          line.startsWith('pr ') &&
          line.includes(pullRequestUrl('active-repository', 18)),
      ).length,
    ).toBe(0);
  });

  test('merges every approved pull request with the head match and without auto merge', () => {
    const result = runStep(repositories, openPullRequests);
    expect(result.log).not.toContain(
      `pr merge --auto --squash --match-head-commit active-repository-pull-request-16 ${pullRequestUrl('active-repository', 16)}`,
    );
    expect(result.log).toContain(
      `pr merge --squash --match-head-commit active-repository-pull-request-16 ${pullRequestUrl('active-repository', 16)}`,
    );
  });

  test('reports a merge failure without retrying with auto merge', () => {
    const refusedUrl = pullRequestUrl('active-repository', 16);
    const result = runStep(repositories, openPullRequests, [refusedUrl]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('failed to merge pull request');
    expect(result.log.filter((line) => line.includes(refusedUrl))).toEqual([
      `pr review --approve ${refusedUrl}`,
      `pr merge --squash --match-head-commit active-repository-pull-request-16 ${refusedUrl}`,
    ]);
  });

  test('leaves a pull request whose latest check failed untouched', () => {
    const result = runStep(repositories, openPullRequests);
    expect(
      result.log.filter(
        (line) =>
          line.startsWith('pr ') &&
          line.includes(pullRequestUrl('active-repository', 14)),
      ).length,
    ).toBe(0);
  });

  test('leaves a pull request that has no check run untouched', () => {
    const result = runStep(repositories, openPullRequests);
    expect(
      result.log.filter(
        (line) =>
          line.startsWith('pr ') &&
          line.includes(pullRequestUrl('active-repository', 15)),
      ).length,
    ).toBe(0);
  });

  test('leaves a pull request untouched when a failing check run is on a later page', () => {
    const paginatedPullRequests: Record<string, PullRequestEntry[]> = {
      'active-repository': [
        {
          number: 19,
          login: 'hs-bot-gh-app[bot]',
          headRef: 'project-common/update-common-files-20260904000000',
          checkRuns: [],
          checkRunPages: [
            successfulCheckRuns,
            [{ name: 'test', status: 'completed', conclusion: 'failure' }],
          ],
        },
      ],
    };
    const result = runStep(repositories, paginatedPullRequests);
    expect(result.status).toBe(0);
    expect(
      result.log.filter(
        (line) =>
          line.startsWith('pr ') &&
          line.includes(pullRequestUrl('active-repository', 19)),
      ).length,
    ).toBe(0);
  });

  test('approves and merges the common file sync pull request', () => {
    const result = runStep(repositories, openPullRequests);
    expect(result.log).toContain(
      `pr review --approve ${pullRequestUrl('active-repository', 16)}`,
    );
    expect(result.log).toContain(
      `pr merge --squash --match-head-commit active-repository-pull-request-16 ${pullRequestUrl('active-repository', 16)}`,
    );
  });

  test('leaves another bot branch that is not a common file sync untouched', () => {
    const result = runStep(repositories, openPullRequests);
    expect(
      result.log.filter(
        (line) =>
          line.startsWith('pr ') &&
          line.includes(pullRequestUrl('active-repository', 17)),
      ).length,
    ).toBe(0);
  });

  test('leaves pull requests opened by a human untouched', () => {
    const result = runStep(repositories, openPullRequests);
    expect(
      result.log.filter(
        (line) =>
          line.startsWith('pr ') &&
          line.includes(pullRequestUrl('active-repository', 13)),
      ).length,
    ).toBe(0);
  });

  test('leaves a common file sync pull request from a forked repository untouched', () => {
    const forkedPullRequests: Record<string, PullRequestEntry[]> = {
      'active-repository': [
        {
          number: 31,
          login: 'hs-bot-gh-app[bot]',
          headRef: 'project-common/update-common-files-20260902000000',
          headRepositoryFullName: 'forking-user/active-repository',
          checkRuns: successfulCheckRuns,
        },
        {
          number: 32,
          login: 'hs-bot-gh-app[bot]',
          headRef: 'project-common/update-common-files-20260903000000',
          checkRuns: successfulCheckRuns,
        },
      ],
    };
    const result = runStep(repositories, forkedPullRequests);
    expect(result.status).toBe(0);
    expect(
      result.log.filter(
        (line) =>
          line.startsWith('pr ') &&
          line.includes(pullRequestUrl('active-repository', 31)),
      ).length,
    ).toBe(0);
    expect(result.log).toContain(
      `pr review --approve ${pullRequestUrl('active-repository', 32)}`,
    );
    expect(result.log).toContain(
      `pr merge --squash --match-head-commit active-repository-pull-request-32 ${pullRequestUrl('active-repository', 32)}`,
    );
  });

  test('skips archived repositories', () => {
    const result = runStep(repositories, openPullRequests);
    expect(
      result.log.filter((line) => line.includes('/archived-repository/'))
        .length,
    ).toBe(0);
  });
});
