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
import { spawnSync } from 'child_process';

const CHECK_SCRIPT = path.join(
  __dirname,
  '../../../scripts/check-dont-merge-marker.sh',
);

type Fixture = {
  relativePath: string;
  content: string | Buffer;
};

type TestCase = {
  name: string;
  fixtures: Fixture[];
  expectedStatus: number;
  expectedOutputPath?: string;
};

const markerToken = (): string => {
  if (!existsSync(CHECK_SCRIPT)) {
    return ['DONT', 'MERGE'].join('');
  }

  const markerMatch = readFileSync(CHECK_SCRIPT, 'utf8').match(
    /DONT.{0,1}MERGE/,
  );
  if (markerMatch === null) {
    throw new Error('The check script does not contain its marker token.');
  }
  return markerMatch[0];
};

const allowedScriptLine = (): string => {
  const scriptLine = readFileSync(CHECK_SCRIPT, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.startsWith('marker=') && line.endsWith("'"));
  if (scriptLine === undefined) {
    throw new Error('The check script does not define its marker.');
  }
  return scriptLine;
};

const writeFixtures = (directory: string, fixtures: Fixture[]): void => {
  for (const fixture of fixtures) {
    const filePath = path.join(directory, fixture.relativePath);
    const parentDirectory = path.dirname(filePath);
    mkdirSync(parentDirectory, { recursive: true });
    writeFileSync(filePath, fixture.content);
  }
};

describe('marker check script', () => {
  const marker = markerToken();
  const allowedScriptMarkerLine = allowedScriptLine();
  const allowedProjectLine = `- name: Check for ${marker}`;
  const allowedCommitLintLine = `-exec grep -Hn '${marker}' {} \\;)`;

  const testCases: TestCase[] = [
    {
      name: 'accepts an empty tree',
      fixtures: [],
      expectedStatus: 0,
    },
    {
      name: 'reports a marker in a source file',
      fixtures: [
        {
          relativePath: 'src/source.ts',
          content: `const value = '${marker}';\n`,
        },
      ],
      expectedStatus: 1,
      expectedOutputPath: 'src/source.ts',
    },
    {
      name: 'accepts the allowed project workflow line',
      fixtures: [
        {
          relativePath: '.github/workflows/umino-project.yml',
          content: `${allowedProjectLine}\n`,
        },
      ],
      expectedStatus: 0,
    },
    {
      name: 'accepts the allowed commit lint workflow line',
      fixtures: [
        {
          relativePath: '.github/workflows/commit-lint.yml',
          content: `${allowedCommitLintLine}\n`,
        },
      ],
      expectedStatus: 0,
    },
    {
      name: 'accepts the marker definition in the check script',
      fixtures: [
        {
          relativePath: 'scripts/check-dont-merge-marker.sh',
          content: `${allowedScriptMarkerLine}\n`,
        },
      ],
      expectedStatus: 0,
    },
    {
      name: 'reports the marker definition in another script',
      fixtures: [
        {
          relativePath: 'scripts/other-check.sh',
          content: `${allowedScriptMarkerLine}\n`,
        },
      ],
      expectedStatus: 1,
      expectedOutputPath: 'scripts/other-check.sh',
    },
    {
      name: 'reports an extra marker line in the check script',
      fixtures: [
        {
          relativePath: 'scripts/check-dont-merge-marker.sh',
          content: `${allowedScriptMarkerLine}\necho ${marker}\n`,
        },
      ],
      expectedStatus: 1,
      expectedOutputPath: 'scripts/check-dont-merge-marker.sh',
    },
    {
      name: 'reports an extra marker line in the project workflow',
      fixtures: [
        {
          relativePath: '.github/workflows/umino-project.yml',
          content: `${allowedProjectLine}\necho ${marker}\n`,
        },
      ],
      expectedStatus: 1,
      expectedOutputPath: '.github/workflows/umino-project.yml',
    },
    {
      name: 'ignores a marker in a snapshot file',
      fixtures: [
        {
          relativePath: 'src/example.snap',
          content: `${marker}\n`,
        },
      ],
      expectedStatus: 0,
    },
    {
      name: 'reports a marker in a test file under src',
      fixtures: [
        {
          relativePath: 'src/example.test.ts',
          content: `test('${marker}', () => undefined);\n`,
        },
      ],
      expectedStatus: 1,
      expectedOutputPath: 'src/example.test.ts',
    },
    {
      name: 'reports a marker in a file containing NUL bytes',
      fixtures: [
        {
          relativePath: 'src/binary.dat',
          content: Buffer.from(`prefix\0${marker}\0suffix\n`),
        },
      ],
      expectedStatus: 1,
      expectedOutputPath: 'src/binary.dat',
    },
  ];

  test.each(testCases)(
    '$name',
    ({ fixtures, expectedStatus, expectedOutputPath }) => {
      const directory = mkdtempSync(
        path.join(tmpdir(), 'check-dont-merge-marker-'),
      );
      try {
        writeFixtures(directory, fixtures);
        const result = spawnSync('bash', [CHECK_SCRIPT, directory], {
          encoding: 'utf8',
        });

        expect(result.status).toBe(expectedStatus);
        if (expectedOutputPath !== undefined) {
          expect(result.stdout).toContain(
            path.join(directory, expectedOutputPath),
          );
        } else {
          expect(result.stdout).toBe('');
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
});
