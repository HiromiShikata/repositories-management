import { spawnSync } from 'child_process';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/is-whitespace-or-quote-only-diff.sh',
);

test.each([
  ['quote style at the same position is ignored', '-a = "x"\n+a = \'x\'\n', 0],
  ['changed text inside quotes is a real change', '-"one"\n+\'two\'\n', 1],
  ['reordered lines are a real change', '-one\n-two\n+two\n+one\n', 1],
  [
    'multiple quote-only changes are ignored',
    '-"a"\n-"b"\n+\'a\'\n+\'b\'\n',
    0,
  ],
  ['an added line is a real change', '+added\n', 1],
  [
    'file headers are ignored when quote changes match',
    '--- old-file\n+++ new-file\n-a = "x"\n+a = \'x\'\n',
    0,
  ],
])('%s', (_name, diff, expectedStatus) => {
  const result = spawnSync('bash', [scriptPath], {
    input: diff,
    encoding: 'utf8',
  });
  expect(result.status).toBe(expectedStatus);
});
