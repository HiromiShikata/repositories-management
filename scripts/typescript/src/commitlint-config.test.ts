import { Linter } from 'eslint';
import * as fs from 'fs';
import * as path from 'path';

const commitlintConfigPath = path.join(
  __dirname,
  '../../../.github/workflows/configs/commitlint.config.mjs',
);

describe('commitlint configuration', () => {
  test('lints clean with inline configuration disabled and no declared globals', () => {
    const linter = new Linter({ configType: 'flat' });
    const messages = linter.verify(
      fs.readFileSync(commitlintConfigPath, 'utf8'),
      [
        {
          languageOptions: { sourceType: 'module', globals: {} },
          linterOptions: { noInlineConfig: true },
          rules: { 'no-undef': 'error' },
        },
      ],
      'commitlint.config.mjs',
    );

    expect(messages).toEqual([]);
  });
});
