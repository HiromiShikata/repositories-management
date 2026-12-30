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
import * as yaml from 'js-yaml';

const workflowPath = path.join(
  __dirname,
  '../../../.github/workflows/repositories-management.yml',
);
const distributionGatePath = path.join(
  __dirname,
  '../../../scripts/workflow-distribution-gate.sh',
);
const requiredContextsPath = path.join(
  __dirname,
  '../../../scripts/branch-protection-required-contexts.sh',
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const getJobs = (
  workflow: unknown,
): Record<string, Record<string, unknown>> => {
  if (!isRecord(workflow) || !isRecord(workflow.jobs)) {
    throw new Error('workflow jobs were not found');
  }
  const jobs: Record<string, Record<string, unknown>> = {};
  Object.entries(workflow.jobs).forEach(([name, job]) => {
    if (!isRecord(job)) throw new Error(`job ${name} is not a map`);
    jobs[name] = job;
  });
  return jobs;
};

const getNeeds = (job: Record<string, unknown>): string[] => {
  if (!Array.isArray(job.needs)) throw new Error('job needs were not an array');
  if (!job.needs.every((need) => typeof need === 'string')) {
    throw new Error('job needs contained a non-string');
  }
  return job.needs;
};

const keysWithArrayValues = (value: unknown): string[] => {
  if (Array.isArray(value)) return [];
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, child]) => [
    ...(Array.isArray(child) ? [key] : []),
    ...keysWithArrayValues(child),
  ]);
};

test('workflow YAML removes common-file distribution jobs and keeps the distribution dependents', () => {
  const workflow = yaml.load(readFileSync(workflowPath, 'utf8'));
  const jobs = getJobs(workflow);

  expect(Object.keys(jobs)).toEqual(
    expect.arrayContaining([
      'distribution-gate',
      'label-sync',
      'secrets-sync',
      'repository-config',
    ]),
  );
  expect(jobs['update-repos']).toBeUndefined();
  expect(jobs['dependency-pull-request-approval']).toBeUndefined();
  Object.values(jobs).forEach((job) => {
    const needs = job.needs;
    if (Array.isArray(needs)) expect(needs).not.toContain('update-repos');
    if (typeof needs === 'string') expect(needs).not.toBe('update-repos');
  });
  expect(getNeeds(jobs['repository-config'])).toEqual(['distribution-gate']);
  expect(keysWithArrayValues(workflow)).not.toEqual(
    expect.arrayContaining(['FILES_TO_SYNC', 'FILES_TO_REMOVE']),
  );
});

test('distribution gate succeeds and writes distribute output when no synced files exist', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'distribution-gate-no-files-'));
  try {
    const repository = path.join(root, 'repository');
    const bin = path.join(root, 'bin');
    const output = path.join(root, 'github-output');
    const calls = path.join(root, 'gh-calls');
    mkdirSync(repository);
    mkdirSync(bin);
    writeFileSync(
      path.join(bin, 'gh'),
      '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*" >> "$GH_CALLS"\nexit 0\n',
      { mode: 0o755 },
    );
    writeFileSync(
      path.join(repository, '.github-workflow.yml'),
      'name: test\n',
    );
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repository });
    execFileSync('git', ['add', '-A'], { cwd: repository });
    execFileSync(
      'git',
      ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'test'],
      {
        cwd: repository,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Tester',
          GIT_AUTHOR_EMAIL: 'tester@example.com',
          GIT_COMMITTER_NAME: 'Tester',
          GIT_COMMITTER_EMAIL: 'tester@example.com',
        },
      },
    );
    writeFileSync(output, '');
    const result = spawnSync('bash', [distributionGatePath], {
      cwd: repository,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        GH_CALLS: calls,
        GITHUB_OUTPUT: output,
        GATE_EVENT_NAME: 'schedule',
        GATE_UTC_WEEKDAY: '2',
        GATE_REPOSITORY: 'owner/repository',
        GATE_REPOSITORY_LIST_TOKEN: 'fixture-token',
        GATE_WORKFLOW_FILE: '.github-workflow.yml',
      },
    });

    expect(result.status).toBe(0);
    expect(readFileSync(output, 'utf8')).toMatch(/^distribute=(true|false)\n$/);
    expect(result.stderr).not.toContain('No FILES_TO_SYNC entries');
    expect(existsSync(calls)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const ghStub = `#!/usr/bin/env bash
set -uo pipefail
printf '%s\n' "$*" >> "$GH_CALL_LOG"
if [ "$GH_STUB_OUTCOME" = "failure" ]; then
  printf '%s\n' "$GH_STUB_ERROR" >&2
  exit 1
fi
printf '%s\n' "$GH_STUB_BODY"
exit 0
`;

type ContextCase = {
  name: string;
  protectionOutcome: 'success' | 'failure';
  protectionBody: string;
  expectedStatus: number;
  expectedLines: string[];
};

test.each<ContextCase>([
  {
    name: 'prints no context and does not read branch protection when the variable is not true or pending',
    protectionOutcome: 'success',
    protectionBody: JSON.stringify({
      required_status_checks: {
        contexts: ['ci', 'custom-check'],
        checks: [],
      },
    }),
    expectedStatus: 0,
    expectedLines: [],
  },
  {
    name: 'returns no contexts when protection and configuration are empty',
    protectionOutcome: 'success',
    protectionBody: JSON.stringify({
      required_status_checks: { contexts: [], checks: [] },
    }),
    expectedStatus: 0,
    expectedLines: [],
  },
])('$name', (testCase) => {
  const root = mkdtempSync(path.join(tmpdir(), 'required-contexts-'));
  try {
    const bin = path.join(root, 'bin');
    const callLog = path.join(root, 'gh-calls.log');
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'gh'), ghStub, { mode: 0o755 });
    writeFileSync(callLog, '');
    const result = spawnSync(
      'bash',
      [requiredContextsPath, 'HiromiShikata/managed-repo'],
      {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ''}`,
          GH_CALL_LOG: callLog,
          GH_STUB_OUTCOME: testCase.protectionOutcome,
          GH_STUB_BODY: testCase.protectionBody,
          GH_STUB_ERROR: 'gh: Server Error (HTTP 500)',
        },
      },
    );

    expect({
      status: result.status,
      lines: result.stdout.split('\n').filter((line) => line.length > 0),
    }).toEqual({
      status: testCase.expectedStatus,
      lines: testCase.expectedLines,
    });
    expect(readFileSync(callLog, 'utf8')).toContain(
      'repos/HiromiShikata/managed-repo',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
