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

type WorkflowStep = {
  id?: string;
  run?: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const workflowPath = path.join(
  __dirname,
  '../../../.github/workflows/umino-project.yml',
);

const workflowValue: unknown = yaml.load(readFileSync(workflowPath, 'utf8'));
if (!isRecord(workflowValue) || !isRecord(workflowValue.jobs)) {
  throw new Error('The workflow has no jobs mapping.');
}
const steps = Object.values(workflowValue.jobs).flatMap((job) => {
  if (!isRecord(job) || !Array.isArray(job.steps)) {
    throw new Error('A workflow job has no steps array.');
  }
  return job.steps.filter((step): step is WorkflowStep => isRecord(step));
});
const exportStep = steps.find((step) => step.id === 'base-revision-export');

if (exportStep?.run === undefined) {
  throw new Error('The base revision export step has no run script.');
}

const exportRun = exportStep.run;

const git = (directory: string, ...arguments_: string[]): string =>
  execFileSync('git', ['-C', directory, ...arguments_], {
    encoding: 'utf8',
  }).trim();

const createRepository = (
  scriptContent: string | undefined,
  pullRequestScriptContent: string,
): {
  directory: string;
  baseSha: string;
  markerPath: string;
  outputPath: string;
  runnerTemp: string;
} => {
  const directory = mkdtempSync(path.join(tmpdir(), 'base-revision-workspace-'));
  const runnerTemp = mkdtempSync(path.join(tmpdir(), 'base-revision-runner-'));
  const markerPath = path.join(directory, 'marker');
  const outputPath = path.join(runnerTemp, 'output');
  writeFileSync(outputPath, '');
  execFileSync('git', ['-C', directory, 'init', '--quiet']);
  git(directory, 'config', 'user.email', 'test@example.com');
  git(directory, 'config', 'user.name', 'Test User');
  writeFileSync(path.join(directory, 'README.md'), 'base\n');
  if (scriptContent !== undefined) {
    const scriptPath = path.join(directory, 'scripts/pull-request-check-gate.sh');
    mkdirSync(path.dirname(scriptPath), { recursive: true });
    writeFileSync(scriptPath, scriptContent);
  }
  git(directory, 'add', '.');
  git(directory, 'commit', '--quiet', '-m', 'base');
  const baseSha = git(directory, 'rev-parse', 'HEAD');
  const pullRequestScriptPath = path.join(
    directory,
    'scripts/pull-request-check-gate.sh',
  );
  mkdirSync(path.dirname(pullRequestScriptPath), { recursive: true });
  writeFileSync(pullRequestScriptPath, pullRequestScriptContent);
  return { directory, baseSha, markerPath, outputPath, runnerTemp };
};

const runExport = (fixture: ReturnType<typeof createRepository>, baseSha: string) =>
  spawnSync('bash', ['-c', exportRun], {
    cwd: fixture.directory,
    encoding: 'utf8',
    env: {
      ...process.env,
      BASE_SHA: baseSha,
      GITHUB_OUTPUT: fixture.outputPath,
      GITHUB_WORKSPACE: fixture.directory,
      RUNNER_TEMP: fixture.runnerTemp,
    },
  });

const runBaseCheck = (
  fixture: ReturnType<typeof createRepository>,
  root: string,
) =>
  spawnSync(
    'bash',
    [
      path.join(fixture.runnerTemp, 'run-base-check.sh'),
      root,
      'scripts/pull-request-check-gate.sh',
    ],
    {
      cwd: fixture.directory,
      encoding: 'utf8',
      env: { ...process.env, MARKER_PATH: fixture.markerPath },
    },
  );

const rootFromOutput = (outputPath: string): string => {
  const rootLine = readFileSync(outputPath, 'utf8')
    .split('\n')
    .find((line) => line.startsWith('root='));
  if (rootLine === undefined) {
    throw new Error('The export step did not write a root output.');
  }
  return rootLine.slice('root='.length);
};

describe('base revision bootstrap', () => {
  test('exports a valid base without scripts and skips the PR copy', () => {
    const fixture = createRepository(
      undefined,
      '#!/usr/bin/env bash\ntouch "$MARKER_PATH"\n',
    );
    try {
      const exportResult = runExport(fixture, fixture.baseSha);
      expect(exportResult.status).toBe(0);
      expect(existsSync(path.join(fixture.runnerTemp, 'run-base-check.sh'))).toBe(
        true,
      );
      const checkResult = runBaseCheck(fixture, rootFromOutput(fixture.outputPath));
      expect(checkResult.status).toBe(0);
      expect(`${checkResult.stdout}${checkResult.stderr}`).toContain(
        '::notice::scripts/pull-request-check-gate.sh is absent on the base branch; skipping this check',
      );
      expect(existsSync(fixture.markerPath)).toBe(false);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
      rmSync(fixture.runnerTemp, { recursive: true, force: true });
    }
  });

  test('runs the script exported from the base rather than the PR copy', () => {
    const fixture = createRepository(
      '#!/usr/bin/env bash\ntouch "$MARKER_PATH"\n',
      '#!/usr/bin/env bash\nexit 17\n',
    );
    try {
      const exportResult = runExport(fixture, fixture.baseSha);
      expect(exportResult.status).toBe(0);
      const checkResult = runBaseCheck(fixture, rootFromOutput(fixture.outputPath));
      expect(checkResult.status).toBe(0);
      expect(existsSync(fixture.markerPath)).toBe(true);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
      rmSync(fixture.runnerTemp, { recursive: true, force: true });
    }
  });

  test('fails closed when the base export fails', () => {
    const fixture = createRepository(
      '#!/usr/bin/env bash\ntouch "$MARKER_PATH"\n',
      '#!/usr/bin/env bash\ntouch "$MARKER_PATH"\n',
    );
    try {
      const exportResult = runExport(fixture, 'missing-base-sha');
      expect(exportResult.status).not.toBe(0);
      expect(existsSync(path.join(fixture.runnerTemp, 'run-base-check.sh'))).toBe(
        false,
      );
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
      rmSync(fixture.runnerTemp, { recursive: true, force: true });
    }
  });

  test('rejects an empty base revision root', () => {
    const fixture = createRepository(
      '#!/usr/bin/env bash\ntouch "$MARKER_PATH"\n',
      '#!/usr/bin/env bash\ntouch "$MARKER_PATH"\n',
    );
    try {
      const exportResult = runExport(fixture, fixture.baseSha);
      expect(exportResult.status).toBe(0);
      const checkResult = spawnSync(
        'bash',
        [path.join(fixture.runnerTemp, 'run-base-check.sh'), '', 'scripts/check.sh'],
        { encoding: 'utf8' },
      );
      expect(checkResult.status).toBe(1);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
      rmSync(fixture.runnerTemp, { recursive: true, force: true });
    }
  });
});
