import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../check-pull-request-linked-issues-runner.sh',
);

const CLI_RELATIVE_PATH =
  'src/adapter/entry-points/cli/check-pull-request-linked-issues.ts';

const sandboxDirectoriesPendingCleanup: string[] = [];

const makeSandboxDir = (prefix: string): string => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  sandboxDirectoriesPendingCleanup.push(sandbox);
  return sandbox;
};

const createFakeExecutable = (binDir: string, name: string, body: string) => {
  const filePath = path.join(binDir, name);
  fs.writeFileSync(
    filePath,
    `#!/usr/bin/env bash\nset -uo pipefail\n${body}\n`,
  );
  fs.chmodSync(filePath, 0o755);
};

const runRunnerScript = (
  cwd: string,
  binDir: string,
  logPath: string,
  runnerTemp: string,
): { status: number | null; stdout: string; stderr: string } => {
  const result = spawnSync('bash', [scriptPath], {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      INVOCATION_LOG: logPath,
      RUNNER_TEMP: runnerTemp,
    },
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
};

afterEach(() => {
  for (const sandbox of sandboxDirectoriesPendingCleanup) {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
  sandboxDirectoriesPendingCleanup.length = 0;
});

describe('check-pull-request-linked-issues-runner.sh', () => {
  test('runs the local CLI directly when scripts/typescript already carries it, without cloning anything', () => {
    const cwd = makeSandboxDir('linked-issues-runner-local-');
    const runnerTemp = makeSandboxDir('linked-issues-runner-temp-');
    const binDir = makeSandboxDir('linked-issues-runner-bin-');
    const logPath = path.join(cwd, 'invocations.log');

    fs.mkdirSync(
      path.join(cwd, 'scripts/typescript', path.dirname(CLI_RELATIVE_PATH)),
      { recursive: true },
    );
    fs.writeFileSync(
      path.join(cwd, 'scripts/typescript', CLI_RELATIVE_PATH),
      '',
    );

    createFakeExecutable(
      binDir,
      'npm',
      'echo "npm $* cwd=$(pwd)" >> "$INVOCATION_LOG"',
    );
    createFakeExecutable(
      binDir,
      'npx',
      'echo "npx $* cwd=$(pwd)" >> "$INVOCATION_LOG"',
    );
    createFakeExecutable(
      binDir,
      'gh',
      'echo "gh $*" >> "$INVOCATION_LOG"; exit 1',
    );

    const { status, stderr } = runRunnerScript(
      cwd,
      binDir,
      logPath,
      runnerTemp,
    );
    const log = fs.readFileSync(logPath, 'utf8');
    const localScriptDir = path.join(cwd, 'scripts/typescript');

    expect(status).toBe(0);
    expect(stderr).toBe('');
    expect(log).toContain(
      `npm ci --omit=dev --ignore-scripts cwd=${localScriptDir}`,
    );
    expect(log).toContain(`npx tsx ${CLI_RELATIVE_PATH} cwd=${localScriptDir}`);
    expect(log).not.toContain('gh ');
  });

  test('clones HiromiShikata/repositories-management and runs the CLI from there when no local copy exists', () => {
    const cwd = makeSandboxDir('linked-issues-runner-remote-');
    const runnerTemp = makeSandboxDir('linked-issues-runner-temp-');
    const binDir = makeSandboxDir('linked-issues-runner-bin-');
    const logPath = path.join(cwd, 'invocations.log');

    createFakeExecutable(
      binDir,
      'gh',
      [
        'echo "gh $*" >> "$INVOCATION_LOG"',
        'if [ "$1" = "repo" ] && [ "$2" = "clone" ]; then',
        '  mkdir -p "$4/scripts/typescript"',
        'fi',
      ].join('\n'),
    );
    createFakeExecutable(
      binDir,
      'npm',
      'echo "npm $* cwd=$(pwd)" >> "$INVOCATION_LOG"',
    );
    createFakeExecutable(
      binDir,
      'npx',
      'echo "npx $* cwd=$(pwd)" >> "$INVOCATION_LOG"',
    );

    const { status, stderr } = runRunnerScript(
      cwd,
      binDir,
      logPath,
      runnerTemp,
    );
    const log = fs.readFileSync(logPath, 'utf8');
    const clonedScriptDir = path.join(
      runnerTemp,
      'repositories-management-linked-issues-check',
      'scripts/typescript',
    );

    expect(status).toBe(0);
    expect(stderr).toBe('');
    expect(log).toContain(
      'gh repo clone HiromiShikata/repositories-management',
    );
    expect(log).toContain(
      `npm ci --omit=dev --ignore-scripts cwd=${clonedScriptDir}`,
    );
    expect(log).toContain(
      `npx tsx ${CLI_RELATIVE_PATH} cwd=${clonedScriptDir}`,
    );
  });
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readLockfilePackages = (): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(
    fs.readFileSync(path.join(__dirname, '../package-lock.json'), 'utf8'),
  );
  if (!isRecord(parsed) || !isRecord(parsed.packages)) {
    throw new Error('package-lock.json has no packages map');
  }
  return parsed.packages;
};

describe('check-pull-request-linked-issues-runner.sh runtime dependencies', () => {
  test('tsx is a runtime dependency of the root package and its esbuild entry is not marked dev, so npm ci --omit=dev installs the runner command', () => {
    const packages = readLockfilePackages();
    const rootEntry = packages[''];
    const tsxEntry = packages['node_modules/tsx'];
    const esbuildEntry = packages['node_modules/esbuild'];
    expect(
      isRecord(rootEntry) &&
        isRecord(rootEntry.dependencies) &&
        rootEntry.dependencies.tsx,
    ).toBe('4.23.15');
    expect(isRecord(tsxEntry) && tsxEntry.dev === undefined).toBe(true);
    expect(isRecord(esbuildEntry) && esbuildEntry.dev === undefined).toBe(true);
  });
});

describe('check-pull-request-linked-issues-runner.sh clone fallback against the real GitHub API', () => {
  test('gh repo clone HiromiShikata/repositories-management retrieves the exact CLI this runner falls back to, from the ref this test itself runs on', () => {
    const ref =
      process.env.GITHUB_HEAD_REF ||
      execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        encoding: 'utf8',
      }).trim();
    const cloneDir = makeSandboxDir('linked-issues-runner-live-clone-');

    const result = spawnSync(
      'gh',
      [
        'repo',
        'clone',
        'HiromiShikata/repositories-management',
        cloneDir,
        '--',
        '--depth',
        '1',
        '--quiet',
        '--branch',
        ref,
      ],
      { encoding: 'utf8' },
    );

    expect(result.status).toBe(0);
    expect(
      fs.existsSync(
        path.join(cloneDir, 'scripts/typescript', CLI_RELATIVE_PATH),
      ),
    ).toBe(true);
  });
});

describe('check-pull-request-linked-issues-runner.sh phases (GH_TOKEN is given only to the phases that call GitHub)', () => {
  const runPhase = (
    phase: string,
    cwd: string,
    binDir: string,
    logPath: string,
    runnerTemp: string,
    ghToken?: string,
  ): { status: number | null; stderr: string } => {
    const result = spawnSync('bash', [scriptPath, phase], {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        INVOCATION_LOG: logPath,
        RUNNER_TEMP: runnerTemp,
        ...(ghToken === undefined ? {} : { GH_TOKEN: ghToken }),
      },
    });
    return { status: result.status, stderr: result.stderr ?? '' };
  };

  const setUpFakeTools = (binDir: string): void => {
    createFakeExecutable(
      binDir,
      'npm',
      'echo "npm $* cwd=$(pwd)" >> "$INVOCATION_LOG"',
    );
    createFakeExecutable(
      binDir,
      'npx',
      'echo "npx $* cwd=$(pwd)" >> "$INVOCATION_LOG"',
    );
    createFakeExecutable(
      binDir,
      'gh',
      'echo "gh $*" >> "$INVOCATION_LOG"; exit 1',
    );
  };

  test('fetch phase with a local copy records the absolute script directory and runs nothing else', () => {
    const cwd = makeSandboxDir('linked-issues-phase-fetch-');
    const runnerTemp = makeSandboxDir('linked-issues-phase-temp-');
    const binDir = makeSandboxDir('linked-issues-phase-bin-');
    const logPath = path.join(cwd, 'invocations.log');
    fs.mkdirSync(
      path.join(cwd, 'scripts/typescript', path.dirname(CLI_RELATIVE_PATH)),
      {
        recursive: true,
      },
    );
    fs.writeFileSync(
      path.join(cwd, 'scripts/typescript', CLI_RELATIVE_PATH),
      '',
    );
    setUpFakeTools(binDir);

    const { status, stderr } = runPhase(
      'fetch',
      cwd,
      binDir,
      logPath,
      runnerTemp,
    );

    expect(status).toBe(0);
    expect(stderr).toBe('');
    expect(fs.existsSync(logPath)).toBe(false);
    expect(
      fs.readFileSync(
        path.join(runnerTemp, 'check-pull-request-linked-issues-dir'),
        'utf8',
      ),
    ).toBe(`${path.join(cwd, 'scripts/typescript')}\n`);
  });

  test('install phase after fetch runs npm ci --omit=dev --ignore-scripts in the fetched directory, without gh or npx', () => {
    const cwd = makeSandboxDir('linked-issues-phase-install-');
    const runnerTemp = makeSandboxDir('linked-issues-phase-temp-');
    const binDir = makeSandboxDir('linked-issues-phase-bin-');
    const logPath = path.join(cwd, 'invocations.log');
    fs.mkdirSync(
      path.join(cwd, 'scripts/typescript', path.dirname(CLI_RELATIVE_PATH)),
      {
        recursive: true,
      },
    );
    fs.writeFileSync(
      path.join(cwd, 'scripts/typescript', CLI_RELATIVE_PATH),
      '',
    );
    setUpFakeTools(binDir);
    runPhase('fetch', cwd, binDir, logPath, runnerTemp);

    const { status, stderr } = runPhase(
      'install',
      cwd,
      binDir,
      logPath,
      runnerTemp,
      'stub_token',
    );
    const log = fs.readFileSync(logPath, 'utf8');

    expect(status).toBe(0);
    expect(stderr).toBe('');
    expect(log).toBe(
      `npm ci --omit=dev --ignore-scripts cwd=${path.join(cwd, 'scripts/typescript')}\n`,
    );
  });

  test('run phase after install runs npx tsx in the fetched directory and does not install again', () => {
    const cwd = makeSandboxDir('linked-issues-phase-run-');
    const runnerTemp = makeSandboxDir('linked-issues-phase-temp-');
    const binDir = makeSandboxDir('linked-issues-phase-bin-');
    const logPath = path.join(cwd, 'invocations.log');
    fs.mkdirSync(
      path.join(cwd, 'scripts/typescript', path.dirname(CLI_RELATIVE_PATH)),
      {
        recursive: true,
      },
    );
    fs.writeFileSync(
      path.join(cwd, 'scripts/typescript', CLI_RELATIVE_PATH),
      '',
    );
    setUpFakeTools(binDir);
    runPhase('fetch', cwd, binDir, logPath, runnerTemp);
    runPhase('install', cwd, binDir, logPath, runnerTemp);
    fs.rmSync(logPath);

    const { status, stderr } = runPhase(
      'run',
      cwd,
      binDir,
      logPath,
      runnerTemp,
    );
    const log = fs.readFileSync(logPath, 'utf8');

    expect(status).toBe(0);
    expect(stderr).toBe('');
    expect(log).toBe(
      `npx tsx ${CLI_RELATIVE_PATH} cwd=${path.join(cwd, 'scripts/typescript')}\n`,
    );
  });

  test('an unknown phase fails with status 2 and invokes nothing', () => {
    const cwd = makeSandboxDir('linked-issues-phase-unknown-');
    const runnerTemp = makeSandboxDir('linked-issues-phase-temp-');
    const binDir = makeSandboxDir('linked-issues-phase-bin-');
    const logPath = path.join(cwd, 'invocations.log');
    setUpFakeTools(binDir);

    const { status, stderr } = runPhase(
      'bogus',
      cwd,
      binDir,
      logPath,
      runnerTemp,
    );

    expect(status).toBe(2);
    expect(stderr).toContain('unknown phase: bogus');
    expect(fs.existsSync(logPath)).toBe(false);
  });

  test('fetch phase without a local copy runs gh repo clone only', () => {
    const cwd = makeSandboxDir('linked-issues-phase-fetch-remote-');
    const runnerTemp = makeSandboxDir('linked-issues-phase-temp-');
    const binDir = makeSandboxDir('linked-issues-phase-bin-');
    const logPath = path.join(cwd, 'invocations.log');
    createFakeExecutable(
      binDir,
      'gh',
      [
        'echo "gh $*" >> "$INVOCATION_LOG"',
        'mkdir -p "$4/scripts/typescript"',
      ].join('\n'),
    );
    createFakeExecutable(binDir, 'npm', 'echo "npm $*" >> "$INVOCATION_LOG"');
    createFakeExecutable(binDir, 'npx', 'echo "npx $*" >> "$INVOCATION_LOG"');

    const { status, stderr } = runPhase(
      'fetch',
      cwd,
      binDir,
      logPath,
      runnerTemp,
    );
    const log = fs.readFileSync(logPath, 'utf8');

    expect(status).toBe(0);
    expect(stderr).toBe('');
    expect(log).toContain('gh repo clone');
    expect(log).not.toContain('npm ');
    expect(log).not.toContain('npx ');
  });

  test('install phase passes inherited GH_TOKEN to npm', () => {
    const cwd = makeSandboxDir('linked-issues-phase-token-');
    const runnerTemp = makeSandboxDir('linked-issues-phase-temp-');
    const binDir = makeSandboxDir('linked-issues-phase-bin-');
    const logPath = path.join(cwd, 'invocations.log');
    fs.mkdirSync(
      path.join(cwd, 'scripts/typescript', path.dirname(CLI_RELATIVE_PATH)),
      { recursive: true },
    );
    fs.writeFileSync(
      path.join(cwd, 'scripts/typescript', CLI_RELATIVE_PATH),
      '',
    );
    fs.writeFileSync(
      path.join(runnerTemp, 'check-pull-request-linked-issues-dir'),
      `${path.join(cwd, 'scripts/typescript')}\n`,
    );
    createFakeExecutable(
      binDir,
      'npm',
      'printf "npm GH_TOKEN=%s\\n" "${GH_TOKEN-}" >> "$INVOCATION_LOG"',
    );

    const { status, stderr } = runPhase(
      'install',
      cwd,
      binDir,
      logPath,
      runnerTemp,
      'stub_token',
    );
    const log = fs.readFileSync(logPath, 'utf8');

    expect(status).toBe(0);
    expect(stderr).toBe('');
    expect(log).toBe('npm GH_TOKEN=stub_token\n');
  });
});
