import { execFileSync, spawnSync } from 'child_process';
import {
  chmodSync,
  copyFileSync,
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
const titleRecheckWorkflowPath = path.join(
  __dirname,
  '../../../.github/workflows/pull-request-title-recheck.yml',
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

const runForStep = (id: string): string => {
  const step = steps.find((candidate) => candidate.id === id);
  if (step?.run === undefined) {
    throw new Error(`The ${id} step has no run script.`);
  }
  return step.run;
};

const gitleaksRun = runForStep('gitleaks-run');
const titleRecheckWorkflowValue: unknown = yaml.load(
  readFileSync(titleRecheckWorkflowPath, 'utf8'),
);
if (
  !isRecord(titleRecheckWorkflowValue) ||
  !isRecord(titleRecheckWorkflowValue.jobs)
) {
  throw new Error('The title recheck workflow has no jobs mapping.');
}
const titleRecheckSteps = Object.values(titleRecheckWorkflowValue.jobs).flatMap(
  (job) => {
    if (!isRecord(job) || !Array.isArray(job.steps)) {
      throw new Error('The title recheck workflow job has no steps array.');
    }
    return job.steps.filter(
      (step): step is WorkflowStep => isRecord(step),
    );
  },
);
const titleRecheckStep = titleRecheckSteps.find(
  (step) => step.run !== undefined,
);
if (titleRecheckStep?.run === undefined) {
  throw new Error('The title recheck workflow has no run script.');
}
const titleRecheckRun = titleRecheckStep.run;
const gateRun = steps.find(
  (step) => step.run?.includes('scripts/pull-request-check-gate.sh'),
)?.run;
if (gateRun === undefined) {
  throw new Error('The pull request check gate step has no run script.');
}

const git = (directory: string, ...arguments_: string[]): string =>
  execFileSync('git', ['-C', directory, ...arguments_], {
    encoding: 'utf8',
  }).trim();

const createRepository = (
  scriptContent: string | undefined,
  pullRequestScriptContent: string,
  baseIgnoreContent?: string,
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
  const baseCheckoutPath = path.join(directory, 'base-checkout');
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
  if (baseIgnoreContent !== undefined) {
    writeFileSync(path.join(directory, '.gitleaksignore'), baseIgnoreContent);
  }
  git(directory, 'add', '.');
  git(directory, 'commit', '--quiet', '-m', 'base');
  const baseSha = git(directory, 'rev-parse', 'HEAD');
  mkdirSync(baseCheckoutPath, { recursive: true });
  if (scriptContent !== undefined) {
    mkdirSync(path.join(baseCheckoutPath, 'scripts'), { recursive: true });
    copyFileSync(
      path.join(directory, 'scripts/pull-request-check-gate.sh'),
      path.join(baseCheckoutPath, 'scripts/pull-request-check-gate.sh'),
    );
  }
  if (baseIgnoreContent !== undefined) {
    copyFileSync(
      path.join(directory, '.gitleaksignore'),
      path.join(baseCheckoutPath, '.gitleaksignore'),
    );
  }
  const pullRequestScriptPath = path.join(
    directory,
    'scripts/pull-request-check-gate.sh',
  );
  mkdirSync(path.dirname(pullRequestScriptPath), { recursive: true });
  writeFileSync(pullRequestScriptPath, pullRequestScriptContent);
  return { directory, baseSha, markerPath, outputPath, runnerTemp };
};

const runExport = (
  fixture: ReturnType<typeof createRepository>,
  baseSha: string,
  outcome = 'success',
) =>
  spawnSync('bash', ['-c', exportRun], {
    cwd: fixture.directory,
    encoding: 'utf8',
    env: {
      ...process.env,
      BASE_SHA: baseSha,
      BASE_CHECKOUT_OUTCOME: outcome,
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

const runWorkflowScript = (
  script: string,
  root: string,
  runnerTemp: string,
  workspace: string,
) =>
  spawnSync('bash', ['-c', script], {
    cwd: workspace,
    encoding: 'utf8',
    env: {
      ...process.env,
      GITHUB_WORKSPACE: workspace,
      ROOT: root,
      RUNNER_TEMP: runnerTemp,
    },
  });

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

  test('exports the optional base gitleaks ignore', () => {
    const fixture = createRepository(
      undefined,
      '#!/usr/bin/env bash\nexit 0\n',
      'base ignore\n',
    );
    try {
      const exportResult = runExport(fixture, fixture.baseSha);
      expect(exportResult.status).toBe(0);
      expect(
        readFileSync(
          path.join(rootFromOutput(fixture.outputPath), '.gitleaksignore'),
          'utf8',
        ),
      ).toBe('base ignore\n');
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
      const exportResult = runExport(fixture, 'missing-base-sha', 'failure');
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

  test('fails gitleaks when the base script has no configuration', () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'gitleaks-workspace-'));
    const runnerTemp = mkdtempSync(path.join(tmpdir(), 'gitleaks-runner-'));
    const root = path.join(workspace, 'base');
    const markerPath = path.join(workspace, 'marker');
    try {
      mkdirSync(path.join(root, 'scripts'), { recursive: true });
      writeFileSync(
        path.join(root, 'scripts/pull-request-gitleaks.sh'),
        `#!/usr/bin/env bash\ntouch "${markerPath}"\n`,
      );
      writeFileSync(
        path.join(runnerTemp, 'run-base-check.sh'),
        '#!/usr/bin/env bash\ntouch "$MARKER_PATH"\n',
      );
      chmodSync(path.join(runnerTemp, 'run-base-check.sh'), 0o755);
      const result = spawnSync('bash', ['-c', gitleaksRun], {
        cwd: workspace,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_WORKSPACE: workspace,
          MARKER_PATH: markerPath,
          ROOT: root,
          RUNNER_TEMP: runnerTemp,
        },
      });
      expect(result.status).not.toBe(0);
      expect(existsSync(markerPath)).toBe(false);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  test.each([
    {
      name: 'removes a PR-provided ignore when the base has none',
      baseIgnore: undefined,
      workspaceIgnore: 'pr ignore\n',
      expectedIgnore: undefined,
    },
    {
      name: 'copies the base ignore over the PR-provided ignore',
      baseIgnore: 'base ignore\n',
      workspaceIgnore: 'pr ignore\n',
      expectedIgnore: 'base ignore\n',
    },
  ])('$name', ({ baseIgnore, workspaceIgnore, expectedIgnore }) => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'gitleaks-ignore-workspace-'));
    const runnerTemp = mkdtempSync(path.join(tmpdir(), 'gitleaks-ignore-runner-'));
    const root = path.join(workspace, 'base');
    const markerPath = path.join(workspace, 'marker');
    try {
      mkdirSync(path.join(root, 'scripts'), { recursive: true });
      writeFileSync(
        path.join(root, 'scripts/pull-request-gitleaks.sh'),
        `#!/usr/bin/env bash\ntouch "${markerPath}"\n`,
      );
      writeFileSync(path.join(root, '.gitleaks.toml'), 'base config\n');
      if (baseIgnore !== undefined) {
        writeFileSync(path.join(root, '.gitleaksignore'), baseIgnore);
      }
      writeFileSync(path.join(workspace, '.gitleaksignore'), workspaceIgnore);
      writeFileSync(
        path.join(runnerTemp, 'run-base-check.sh'),
        '#!/usr/bin/env bash\ntouch "$MARKER_PATH"\n',
      );
      chmodSync(path.join(runnerTemp, 'run-base-check.sh'), 0o755);
      const result = spawnSync('bash', ['-c', gitleaksRun], {
        cwd: workspace,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_WORKSPACE: workspace,
          MARKER_PATH: markerPath,
          ROOT: root,
          RUNNER_TEMP: runnerTemp,
        },
      });
      expect(result.status).toBe(0);
      expect(existsSync(markerPath)).toBe(true);
      if (expectedIgnore === undefined) {
        expect(existsSync(path.join(workspace, '.gitleaksignore'))).toBe(false);
      } else {
        expect(
          readFileSync(path.join(workspace, '.gitleaksignore'), 'utf8'),
        ).toBe(expectedIgnore);
      }
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  test('fails the gate for partial scripts and skips a bootstrap base', () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'gate-workspace-'));
    const runnerTemp = mkdtempSync(path.join(tmpdir(), 'gate-runner-'));
    const partialRoot = path.join(workspace, 'partial-base');
    const bootstrapRoot = path.join(workspace, 'bootstrap-base');
    try {
      mkdirSync(path.join(partialRoot, 'scripts'), { recursive: true });
      writeFileSync(
        path.join(partialRoot, 'scripts/check-dont-merge-marker.sh'),
        '#!/usr/bin/env bash\nexit 0\n',
      );
      mkdirSync(bootstrapRoot, { recursive: true });
      writeFileSync(
        path.join(runnerTemp, 'run-base-check.sh'),
        '#!/usr/bin/env bash\nexit 0\n',
      );
      chmodSync(path.join(runnerTemp, 'run-base-check.sh'), 0o755);
      const partialResult = runWorkflowScript(
        gateRun,
        partialRoot,
        runnerTemp,
        workspace,
      );
      expect(partialResult.status).not.toBe(0);
      expect(`${partialResult.stdout}${partialResult.stderr}`).toContain(
        'base has check scripts but no pull-request-check-gate.sh',
      );

      const bootstrapResult = runWorkflowScript(
        gateRun,
        bootstrapRoot,
        runnerTemp,
        workspace,
      );
      expect(bootstrapResult.status).toBe(0);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  test('skips a bootstrap base with only unrelated scripts', () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'gate-unrelated-workspace-'));
    const runnerTemp = mkdtempSync(path.join(tmpdir(), 'gate-unrelated-runner-'));
    const root = path.join(workspace, 'base');
    try {
      mkdirSync(path.join(root, 'scripts'), { recursive: true });
      writeFileSync(
        path.join(root, 'scripts/unrelated-example.sh'),
        '#!/usr/bin/env bash\n',
      );
      writeFileSync(
        path.join(runnerTemp, 'run-base-check.sh'),
        '#!/usr/bin/env bash\nexit 0\n',
      );
      chmodSync(path.join(runnerTemp, 'run-base-check.sh'), 0o755);
      const result = runWorkflowScript(gateRun, root, runnerTemp, workspace);
      expect(result.status).toBe(0);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  test.each([
    'scripts/check-dont-merge-marker.sh',
    'scripts/check-pull-request-linked-issues-runner.sh',
    'scripts/pull-request-commit-lint.sh',
    'scripts/pull-request-gitleaks.sh',
    'scripts/pull-request-title-check.sh',
    'scripts/reject-bare-issue-number-references.sh',
  ])('fails when the base has only managed script %s', (scriptPath) => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'gate-managed-workspace-'));
    const runnerTemp = mkdtempSync(path.join(tmpdir(), 'gate-managed-runner-'));
    const root = path.join(workspace, 'base');
    try {
      mkdirSync(path.dirname(path.join(root, scriptPath)), { recursive: true });
      writeFileSync(path.join(root, scriptPath), '#!/usr/bin/env bash\nexit 0\n');
      writeFileSync(
        path.join(runnerTemp, 'run-base-check.sh'),
        '#!/usr/bin/env bash\nexit 0\n',
      );
      chmodSync(path.join(runnerTemp, 'run-base-check.sh'), 0o755);
      const result = runWorkflowScript(gateRun, root, runnerTemp, workspace);
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toContain(
        'base has check scripts but no pull-request-check-gate.sh',
      );
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  test('runs the gate when the base gate script is present', () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'gate-present-workspace-'));
    const runnerTemp = mkdtempSync(path.join(tmpdir(), 'gate-present-runner-'));
    const root = path.join(workspace, 'base');
    try {
      mkdirSync(path.join(root, 'scripts'), { recursive: true });
      writeFileSync(
        path.join(root, 'scripts/pull-request-check-gate.sh'),
        '#!/usr/bin/env bash\nexit 0\n',
      );
      writeFileSync(
        path.join(runnerTemp, 'run-base-check.sh'),
        '#!/usr/bin/env bash\nexit 0\n',
      );
      chmodSync(path.join(runnerTemp, 'run-base-check.sh'), 0o755);
      const result = runWorkflowScript(gateRun, root, runnerTemp, workspace);
      expect(result.status).toBe(0);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  test.each([
    { name: 'skips an absent base script', scriptContent: undefined },
    {
      name: 'runs the base script when present',
      scriptContent: '#!/usr/bin/env bash\ntouch "$MARKER_PATH"\n',
    },
  ])('$name', ({ scriptContent }) => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'title-recheck-workspace-'));
    const baseRevision = path.join(workspace, 'base-revision');
    const markerPath = path.join(workspace, 'marker');
    try {
      mkdirSync(path.join(baseRevision, 'scripts'), { recursive: true });
      if (scriptContent !== undefined) {
        writeFileSync(
          path.join(baseRevision, 'scripts/pull-request-title-recheck.sh'),
          scriptContent,
        );
      }
      const result = spawnSync('bash', ['-c', titleRecheckRun], {
        cwd: workspace,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_WORKSPACE: workspace,
          MARKER_PATH: markerPath,
        },
      });
      expect(result.status).toBe(0);
      if (scriptContent === undefined) {
        expect(`${result.stdout}${result.stderr}`).toContain(
          '::notice::pull-request-title-recheck.sh is absent on the base branch; skipping',
        );
        expect(existsSync(markerPath)).toBe(false);
      } else {
        expect(existsSync(markerPath)).toBe(true);
      }
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
