import { spawnSync } from 'child_process';
import * as path from 'path';

const scriptPath = path.join(
  __dirname,
  '../../../scripts/is-whitespace-or-quote-only-diff.sh',
);

test.each([
  ['quote-only changes are ignored', '-"one"\n+\'two\'\n', 0],
  ['line reordering is a real change', '-one\n-two\n+two\n+one\n', 1],
])('%s', (_name, diff, expectedStatus) => {
  const result = spawnSync('bash', [scriptPath], {
    input: diff,
    encoding: 'utf8',
  });
  expect(result.status).toBe(expectedStatus);
});
