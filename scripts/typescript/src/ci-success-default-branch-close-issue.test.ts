import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/ci-success-default-branch-close-issue.sh',
);

const ghStubSource = `#!/usr/bin/env bash
set -euo pipefail

printf '%s\\n' "$(printf '%q ' "$@")" >> "$GH_CALL_LOG"
case "\${1:-} \${2:-}" in
  "issue list")
    cat "$STUB_ISSUES_JSON"
    ;;
  "issue comment")
    ;;
  "issue close")
    ;;
  "api "*)
    printf '%s\n' "$STUB_CURRENT_HEAD_SHA"
    ;;
  *)
    printf 'unexpected gh invocation: %s\\n' "$*" >&2
    exit 1
    ;;
esac
`;

type CloseIssueEnvironment = {
  REPOSITORY?: string;
  ISSUE_TITLE?: string;
  RUN_URL?: string;
  HEAD_SHA?: string;
  HEAD_BRANCH?: string;
  STUB_CURRENT_HEAD_SHA?: string;
};

type StubIssue = {
  number: number;
  title: string;
  author: { is_bot: boolean; login: string };
};

const runCloseIssueScript = (
  environment: CloseIssueEnvironment,
  issues: StubIssue[] = [],
): {
  exitCode: number | null;
  ghCallLog: string[];
  stdout: string;
  stderr: string;
} => {
  const sandbox = fs.mkdtempSync(
    path.join(os.tmpdir(), 'ci-success-default-branch-close-issue-'),
  );
  try {
    const stubDirectory = path.join(sandbox, 'bin');
    fs.mkdirSync(stubDirectory);
    const stubPath = path.join(stubDirectory, 'gh');
    fs.writeFileSync(stubPath, ghStubSource);
    fs.chmodSync(stubPath, 0o755);

    const ghCallLogPath = path.join(sandbox, 'gh-calls.log');
    const issuesPath = path.join(sandbox, 'issues.json');
    fs.writeFileSync(ghCallLogPath, '');
    fs.writeFileSync(issuesPath, JSON.stringify(issues));

    const scriptEnv: Record<string, string> = {
      PATH: `${stubDirectory}:${process.env.PATH ?? ''}`,
      GH_TOKEN: 'stub-token',
      GH_CALL_LOG: ghCallLogPath,
      STUB_ISSUES_JSON: issuesPath,
      STUB_CURRENT_HEAD_SHA:
        environment.STUB_CURRENT_HEAD_SHA ?? environment.HEAD_SHA ?? '',
    };
    for (const [name, value] of Object.entries(environment)) {
      if (value !== undefined) {
        scriptEnv[name] = value;
      }
    }

    const outcome = spawnSync('bash', [scriptPath], {
      encoding: 'utf8',
      env: scriptEnv,
    });

    return {
      exitCode: outcome.status,
      ghCallLog: fs
        .readFileSync(ghCallLogPath, 'utf8')
        .split('\n')
        .filter((line) => line.length > 0),
      stdout: outcome.stdout ?? '',
      stderr: outcome.stderr ?? '',
    };
  } finally {
    fs.rmSync(sandbox, { recursive: true });
  }
};

describe('ci-success-default-branch-close-issue.sh', () => {
  const REPOSITORY = 'HiromiShikata/test-repo';
  const ISSUE_TITLE = '[CI] Default branch: CI CI failure';
  const RUN_URL = 'https://github.com/HiromiShikata/test-repo/actions/runs/123';
  const HEAD_SHA = 'current-head-sha';
  const HEAD_BRANCH = 'main';

  test.each([
    {
      name: 'exact title authored by app/github-actions',
      issues: [
        {
          number: 42,
          title: ISSUE_TITLE,
          author: { is_bot: true, login: 'app/github-actions' },
        },
      ],
      expectedIssueNumber: 42,
    },
    {
      name: 'title prefix only',
      issues: [
        {
          number: 43,
          title: `${ISSUE_TITLE} extra`,
          author: { is_bot: true, login: 'app/github-actions' },
        },
      ],
      expectedIssueNumber: undefined,
    },
    {
      name: 'different workflow name',
      issues: [
        {
          number: 44,
          title: '[CI] Default branch: Other CI failure',
          author: { is_bot: true, login: 'app/github-actions' },
        },
      ],
      expectedIssueNumber: undefined,
    },
    {
      name: 'different case',
      issues: [
        {
          number: 45,
          title: ISSUE_TITLE.toLowerCase(),
          author: { is_bot: true, login: 'app/github-actions' },
        },
      ],
      expectedIssueNumber: undefined,
    },
    {
      name: 'exact title authored by a human account',
      issues: [
        {
          number: 46,
          title: ISSUE_TITLE,
          author: { is_bot: false, login: 'someone-else' },
        },
      ],
      expectedIssueNumber: undefined,
    },
    {
      name: 'exact title authored by another app',
      issues: [
        {
          number: 47,
          title: ISSUE_TITLE,
          author: { is_bot: true, login: 'app/some-other-app' },
        },
      ],
      expectedIssueNumber: undefined,
    },
  ])(
    'closes only the matching open issue: $name',
    ({ issues, expectedIssueNumber }) => {
      const result = runCloseIssueScript(
        { REPOSITORY, ISSUE_TITLE, RUN_URL, HEAD_SHA, HEAD_BRANCH },
        issues,
      );

      expect(result.exitCode).toBe(0);
      expect(result.ghCallLog[0]).toContain('api');
      expect(result.ghCallLog[1]).toContain('issue list');
      const commentCall = result.ghCallLog.find((call) =>
        call.includes('issue comment'),
      );
      const closeCall = result.ghCallLog.find((call) =>
        call.includes('issue close'),
      );
      if (expectedIssueNumber === undefined) {
        expect(commentCall).toBeUndefined();
        expect(closeCall).toBeUndefined();
      } else {
        expect(commentCall).toContain(String(expectedIssueNumber));
        expect(commentCall).toContain(RUN_URL);
        expect(closeCall).toContain(String(expectedIssueNumber));
        expect(closeCall).toContain('--reason completed');
      }
    },
  );

  test('does nothing when no matching open issue exists', () => {
    const result = runCloseIssueScript({
      REPOSITORY,
      ISSUE_TITLE,
      RUN_URL,
      HEAD_SHA,
      HEAD_BRANCH,
    });

    expect(result.exitCode).toBe(0);
    expect(result.ghCallLog).toHaveLength(2);
    expect(result.ghCallLog[0]).toContain('api');
    expect(result.ghCallLog[1]).toContain('issue list');
    expect(result.ghCallLog.join('\n')).not.toContain('issue comment');
    expect(result.ghCallLog.join('\n')).not.toContain('issue close');
  });

  test.each([
    {
      name: 'RUN_URL',
      environment: { REPOSITORY, ISSUE_TITLE, HEAD_SHA, HEAD_BRANCH },
    },
    {
      name: 'HEAD_SHA',
      environment: { REPOSITORY, ISSUE_TITLE, RUN_URL, HEAD_BRANCH },
    },
    {
      name: 'HEAD_BRANCH',
      environment: { REPOSITORY, ISSUE_TITLE, RUN_URL, HEAD_SHA },
    },
  ])(
    'fails with a diagnostic when $name is missing',
    ({ name, environment }) => {
      const result = runCloseIssueScript(environment);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        `${name} environment variable is required`,
      );
      expect(result.ghCallLog).toHaveLength(0);
    },
  );

  test('skips closing when the successful run is not the current default-branch head', () => {
    const result = runCloseIssueScript(
      {
        REPOSITORY,
        ISSUE_TITLE,
        RUN_URL,
        HEAD_SHA: 'stale-head-sha',
        HEAD_BRANCH,
        STUB_CURRENT_HEAD_SHA: HEAD_SHA,
      },
      [
        {
          number: 42,
          title: ISSUE_TITLE,
          author: { is_bot: true, login: 'app/github-actions' },
        },
      ],
    );

    expect(result.exitCode).toBe(0);
    expect(result.ghCallLog).toHaveLength(1);
    expect(result.ghCallLog[0]).toContain('api');
    expect(result.ghCallLog.join('\n')).not.toContain('issue list');
    expect(result.ghCallLog.join('\n')).not.toContain('issue comment');
    expect(result.ghCallLog.join('\n')).not.toContain('issue close');
    expect(result.stdout).toMatch(
      /skipped.*close.*current default-branch head/i,
    );
  });

  test('comments and closes a matching issue when the successful run is current', () => {
    const result = runCloseIssueScript(
      { REPOSITORY, ISSUE_TITLE, RUN_URL, HEAD_SHA, HEAD_BRANCH },
      [
        {
          number: 42,
          title: ISSUE_TITLE,
          author: { is_bot: true, login: 'app/github-actions' },
        },
      ],
    );

    expect(result.exitCode).toBe(0);
    expect(result.ghCallLog[0]).toContain('api');
    expect(result.ghCallLog[1]).toContain('issue list');
    expect(result.ghCallLog[2]).toContain('issue comment');
    expect(result.ghCallLog[2]).toContain(RUN_URL);
    expect(result.ghCallLog[3]).toContain('issue close');
    expect(result.ghCallLog[3]).toContain('--reason completed');
  });
});
