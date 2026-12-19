import { spawnSync } from 'child_process';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/is-whitespace-or-quote-only-diff.sh',
);

test.each([
  [
    'quote style at the same position is a real change',
    '-a = "x"\n+a = \'x\'\n',
    1,
  ],
  [
    'quote change that alters shell expansion is a real change',
    '-echo "$HOME"\n+echo \'$HOME\'\n',
    1,
  ],
  ['changed text inside quotes is a real change', '-"one"\n+\'two\'\n', 1],
  ['reordered lines are a real change', '-one\n-two\n+two\n+one\n', 1],
  [
    'multiple quote-only changes are real changes',
    '-"a"\n-"b"\n+\'a\'\n+\'b\'\n',
    1,
  ],
  ['an added line is a real change', '+added\n', 1],
  [
    'file headers are ignored when the changed lines are identical',
    '--- old-file\n+++ new-file\n-a = x\n+a = x\n',
    0,
  ],
  [
    'indentation changes are a real change',
    '-a:\n-  key: v\n+a:\n+    key: v',
    1,
  ],
  ['other whitespace changes are a real change', '-x  y\n+x y', 1],
])('%s', (_name, diff, expectedStatus) => {
  const result = spawnSync('bash', [scriptPath], {
    input: diff,
    encoding: 'utf8',
  });
  expect(result.status).toBe(expectedStatus);
});
