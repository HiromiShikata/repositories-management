import { execFileSync, spawnSync } from 'child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import * as yaml from 'js-yaml';

type WorkflowStep = { id?: string; run?: string };

const workflowPath = path.join(
  __dirname,
  '../../../.github/workflows/umino-project.yml',
);
const workflowValue: unknown = yaml.load(readFileSync(workflowPath, 'utf8'));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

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

const runExport = (
  workspace: string,
  runnerTemp: string,
  outputPath: string,
  outcome: string,
) =>
  spawnSync('bash', ['-c', exportRun], {
    cwd: workspace,
    encoding: 'utf8',
    env: {
      ...process.env,
      BASE_SHA: 'base-sha',
      BASE_CHECKOUT_OUTCOME: outcome,
      GITHUB_OUTPUT: outputPath,
      GITHUB_WORKSPACE: workspace,
      RUNNER_TEMP: runnerTemp,
    },
  });

describe('base export with a missing promisor blob', () => {
  test('uses the base checkout instead of PR checkout git objects', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'base-export-missing-blob-'));
    const source = path.join(root, 'source');
    const normalClone = path.join(root, 'normal-clone');
    const workspace = path.join(root, 'workspace');
    const runnerTemp = path.join(root, 'runner-temp');
    const movedSource = path.join(root, 'source-moved');
    const outputPath = path.join(runnerTemp, 'output');
    mkdirSync(source, { recursive: true });
    mkdirSync(runnerTemp);
    writeFileSync(outputPath, '');
    try {
      execFileSync('git', ['-C', source, 'init', '--quiet']);
      git(source, 'config', 'user.email', 'test@example.com');
      git(source, 'config', 'user.name', 'Test User');
      git(source, 'config', 'uploadpack.allowFilter', 'true');
      mkdirSync(path.join(source, 'scripts'), { recursive: true });
      mkdirSync(path.join(source, '.github/workflows/configs'), {
        recursive: true,
      });
      writeFileSync(
        path.join(source, 'scripts/check-dont-merge-marker.sh'),
        '#!/usr/bin/env bash\ntouch "$MARKER_PATH"\n',
      );
      writeFileSync(path.join(source, '.gitleaks.toml'), 'base config\n');
      writeFileSync(path.join(source, '.gitleaksignore'), 'base ignore\n');
      writeFileSync(
        path.join(source, '.github/workflows/configs/base.yml'),
        'base workflow config\n',
      );
      writeFileSync(path.join(source, 'README.md'), 'base\n');
      git(source, 'add', '.');
      git(source, 'commit', '--quiet', '-m', 'base');
      const baseSha = git(source, 'rev-parse', 'HEAD');
      const scriptBlob = git(source, 'rev-parse', `${baseSha}:scripts/check-dont-merge-marker.sh`);

      execFileSync('git', [
        'clone',
        '--filter=blob:none',
        '--no-checkout',
        `file://${source}`,
        workspace,
      ]);
      git(workspace, 'sparse-checkout', 'set', '--no-cone', 'README.md');
      git(workspace, 'checkout', '--quiet', '--detach', baseSha);
      execFileSync('git', ['clone', '--quiet', `file://${source}`, normalClone]);

      mkdirSync(path.join(workspace, 'base-checkout/scripts'), {
        recursive: true,
      });
      mkdirSync(path.join(workspace, 'base-checkout/.github/workflows/configs'), {
        recursive: true,
      });
      for (const relativePath of [
        'scripts/check-dont-merge-marker.sh',
        '.github/workflows/configs/base.yml',
        '.gitleaks.toml',
        '.gitleaksignore',
      ]) {
        const destination = path.join(workspace, 'base-checkout', relativePath);
        writeFileSync(
          destination,
          readFileSync(path.join(normalClone, relativePath)),
        );
      }
      renameSync(source, movedSource);
      expect(() =>
        execFileSync('git', ['-C', workspace, 'cat-file', '-p', scriptBlob], {
          stdio: 'ignore',
        }),
      ).toThrow();
      const oldArchiveResult = spawnSync(
        'git',
        ['-C', workspace, 'archive', baseSha, 'scripts'],
        { stdio: 'ignore' },
      );
      if (oldArchiveResult.status === 0) {
        throw new Error(
          'the old git archive approach must fail when the promisor is unreachable',
        );
      }
      const exportResult = runExport(workspace, runnerTemp, outputPath, 'success');
      expect(exportResult.status).toBe(0);
      expect(
        existsSync(
          path.join(runnerTemp, 'base-revision/scripts/check-dont-merge-marker.sh'),
        ),
      ).toBe(true);
      expect(
        readFileSync(path.join(runnerTemp, 'base-revision/.gitleaks.toml'), 'utf8'),
      ).toBe('base config\n');
      expect(existsSync(path.join(workspace, 'base-checkout'))).toBe(false);
    } catch (error) {
      if (existsSync(source)) {
        rmSync(source, { recursive: true, force: true });
      }
      throw error;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('exports copied files, fails closed, and supports bootstrap bases', () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'base-export-workspace-'));
    const runnerTemp = mkdtempSync(path.join(tmpdir(), 'base-export-runner-'));
    const outputPath = path.join(runnerTemp, 'output');
    try {
      writeFileSync(outputPath, '');
      mkdirSync(path.join(workspace, 'base-checkout/scripts'), {
        recursive: true,
      });
      writeFileSync(
        path.join(workspace, 'base-checkout/scripts/check.sh'),
        '#!/usr/bin/env bash\ntouch "$MARKER_PATH"\n',
      );
      writeFileSync(path.join(workspace, 'base-checkout/.gitleaks.toml'), 'config\n');
      const success = runExport(workspace, runnerTemp, outputPath, 'success');
      expect(success.status).toBe(0);
      expect(existsSync(path.join(runnerTemp, 'base-revision/scripts/check.sh'))).toBe(true);
      expect(existsSync(path.join(workspace, 'base-checkout'))).toBe(false);

      writeFileSync(outputPath, '');
      rmSync(path.join(runnerTemp, 'run-base-check.sh'), { force: true });
      rmSync(path.join(workspace, 'base-checkout'), {
        recursive: true,
        force: true,
      });
      mkdirSync(path.join(workspace, 'base-checkout'));
      const failure = runExport(workspace, runnerTemp, outputPath, 'failure');
      expect(failure.status).not.toBe(0);
      expect(readFileSync(outputPath, 'utf8')).toBe('');

      writeFileSync(outputPath, '');
      rmSync(path.join(workspace, 'base-checkout'), {
        recursive: true,
        force: true,
      });
      mkdirSync(path.join(workspace, 'base-checkout'));
      mkdirSync(path.join(workspace, 'scripts'));
      const markerPath = path.join(workspace, 'pr-tree-marker');
      writeFileSync(
        path.join(workspace, 'scripts/check-dont-merge-marker.sh'),
        `#!/usr/bin/env bash\ntouch "${markerPath}"\n`,
      );
      const bootstrap = runExport(workspace, runnerTemp, outputPath, 'success');
      expect(bootstrap.status).toBe(0);
      const check = spawnSync(
        'bash',
        [path.join(runnerTemp, 'run-base-check.sh'), path.join(runnerTemp, 'base-revision'), 'scripts/check-dont-merge-marker.sh'],
        { cwd: workspace, encoding: 'utf8' },
      );
      expect(check.status).toBe(0);
      expect(`${check.stdout}${check.stderr}`).toContain('::notice::');
      expect(existsSync(markerPath)).toBe(false);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  test('fails closed when a successful checkout directory is missing', () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'base-export-missing-workspace-'));
    const runnerTemp = mkdtempSync(path.join(tmpdir(), 'base-export-missing-runner-'));
    const outputPath = path.join(runnerTemp, 'output');
    try {
      writeFileSync(outputPath, '');
      const result = runExport(workspace, runnerTemp, outputPath, 'success');
      expect(result.status).not.toBe(0);
      expect(existsSync(path.join(runnerTemp, 'run-base-check.sh'))).toBe(false);
      expect(readFileSync(outputPath, 'utf8')).toBe('');
      expect(`${result.stdout}${result.stderr}`).not.toContain('root=');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  test('fails closed when copying the base checkout fails', () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'base-export-copy-failure-workspace-'));
    const runnerTemp = mkdtempSync(path.join(tmpdir(), 'base-export-copy-failure-runner-'));
    const outputPath = path.join(runnerTemp, 'output');
    try {
      writeFileSync(outputPath, '');
      mkdirSync(path.join(workspace, 'base-checkout'), { recursive: true });
      writeFileSync(path.join(workspace, 'base-checkout/scripts'), 'unreadable\n');
      chmodSync(path.join(workspace, 'base-checkout/scripts'), 0o000);
      const result = runExport(workspace, runnerTemp, outputPath, 'success');
      expect(result.status).not.toBe(0);
      expect(existsSync(path.join(runnerTemp, 'run-base-check.sh'))).toBe(false);
      expect(readFileSync(outputPath, 'utf8')).toBe('');
      expect(`${result.stdout}${result.stderr}`).not.toContain('root=');
    } finally {
      chmodSync(path.join(workspace, 'base-checkout/scripts'), 0o600);
      rmSync(workspace, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });
});
