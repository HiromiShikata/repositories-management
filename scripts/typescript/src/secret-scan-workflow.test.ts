import * as fs from 'fs';
import * as path from 'path';

const workflowContent = fs.readFileSync(
  path.join(__dirname, '../../../.github/workflows/umino-project.yml'),
  'utf8',
);

const extractStepIfExpression = (stepName: string): string => {
  const start = workflowContent.indexOf(`- name: ${stepName}`);
  if (start < 0) throw new Error(`step was not found: ${stepName}`);
  const end = workflowContent.indexOf('- name:', start + 1);
  const block = workflowContent.slice(start, end < 0 ? undefined : end);
  const lines = block.split('\n');
  const ifLineIndex = lines.findIndex((line) => /^\s*if:\s*/.test(line));
  if (ifLineIndex < 0) throw new Error(`if was not found: ${stepName}`);
  const firstLine = lines[ifLineIndex].replace(/^\s*if:\s*/, '').trim();
  const continuation = lines
    .slice(ifLineIndex + 1)
    .filter((line) => line.trim() !== '' && line.length - line.trimStart().length > 8)
    .map((line) => line.trim());
  return [firstLine, ...continuation]
    .filter((part) => !/^[>|][-+]?$/.test(part))
    .join(' ');
};

const evaluateGitleaksCondition = (action: string, variable: string): boolean => {
  const expression = extractStepIfExpression('Run gitleaks on PR commits')
    .replace(/github\.event_name/g, JSON.stringify('pull_request'))
    .replace(/github\.event\.action/g, JSON.stringify(action))
    .replace(
      /vars\.PULL_REQUEST_CHECKS_IN_REPOSITORY_CI/g,
      JSON.stringify(variable),
    )
    .replace(/always\(\)/g, 'true');
  const result: unknown = eval(expression);
  if (typeof result !== 'boolean') throw new Error('expected boolean result');
  return result;
};

describe('Run gitleaks on PR commits step', () => {
  test.each(['opened', 'reopened', 'synchronize'])(
    'runs for pull_request %s when repository CI is not enabled',
    (action) => {
      expect(evaluateGitleaksCondition(action, 'false')).toBe(true);
    },
  );

  test('runs for an edited pull request', () => {
    expect(evaluateGitleaksCondition('edited', 'false')).toBe(true);
  });

  test('skips when repository CI is enabled', () => {
    expect(evaluateGitleaksCondition('opened', 'true')).toBe(false);
  });
});
