import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const typescriptPackageDirectoryPath = path.join(__dirname, '..');
const typescriptPackageJsonPath = path.join(
  typescriptPackageDirectoryPath,
  'package.json',
);
const typescriptPackageLockPath = path.join(
  typescriptPackageDirectoryPath,
  'package-lock.json',
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';

const readJson = (filePath: string): unknown =>
  JSON.parse(fs.readFileSync(filePath, 'utf8'));

const readPackageDevelopmentDependency = (
  packageJson: unknown,
  dependencyName: string,
): unknown => {
  if (!isRecord(packageJson) || !isRecord(packageJson.devDependencies)) {
    return undefined;
  }
  return packageJson.devDependencies[dependencyName];
};

const readLockPackage = (
  packageLock: unknown,
  packagePath: string,
): Record<string, unknown> | undefined => {
  if (!isRecord(packageLock) || !isRecord(packageLock.packages)) {
    return undefined;
  }
  const lockPackage = packageLock.packages[packagePath];
  return isRecord(lockPackage) ? lockPackage : undefined;
};

const hasVersion = (
  packageRecord: Record<string, unknown> | undefined,
  expectedVersion: RegExp,
): boolean =>
  packageRecord !== undefined &&
  typeof packageRecord.version === 'string' &&
  expectedVersion.test(packageRecord.version);

describe('TypeScript 7 compatibility package', () => {
  test('declares the TypeScript 7 compiler alias', () => {
    const packageJson = readJson(typescriptPackageJsonPath);

    expect(
      readPackageDevelopmentDependency(packageJson, '@typescript/native'),
    ).toBe('npm:typescript@^7.0.2');
  });

  test('declares the TypeScript 6 compatibility API alias', () => {
    const packageJson = readJson(typescriptPackageJsonPath);

    expect(readPackageDevelopmentDependency(packageJson, 'typescript')).toBe(
      'npm:@typescript/typescript6@^6.0.2',
    );
  });

  test('locks both aliases and their root development dependency specs', () => {
    const packageLock = readJson(typescriptPackageLockPath);
    const rootPackage = readLockPackage(packageLock, '');
    const nativePackage = readLockPackage(
      packageLock,
      'node_modules/@typescript/native',
    );
    const compatibilityPackage = readLockPackage(
      packageLock,
      'node_modules/typescript',
    );
    const rootDevelopmentDependencies =
      rootPackage !== undefined && isRecord(rootPackage.devDependencies)
        ? rootPackage.devDependencies
        : {};

    expect(rootPackage?.devDependencies).toEqual({
      ...rootDevelopmentDependencies,
      '@typescript/native': 'npm:typescript@^7.0.2',
      typescript: 'npm:@typescript/typescript6@^6.0.2',
    });
    expect(hasVersion(nativePackage, /^7\.0\.2$/)).toBe(true);
    expect(hasVersion(compatibilityPackage, /^6\./)).toBe(true);
    expect(compatibilityPackage?.name).toBe('@typescript/typescript6');
  });

  test('uses the compatibility API module and TypeScript 7 tsc binary', () => {
    const packageJson = readJson(typescriptPackageJsonPath);
    const installedPackageJsonPath = require.resolve('typescript/package.json');
    const installedPackage = readJson(installedPackageJsonPath);
    const tscVersion = execFileSync(
      'npx',
      ['tsc', '--version'],
      { cwd: typescriptPackageDirectoryPath, encoding: 'utf8' },
    ).trim();

    expect(readPackageDevelopmentDependency(packageJson, 'typescript')).toBe(
      'npm:@typescript/typescript6@^6.0.2',
    );
    expect(isRecord(installedPackage)).toBe(true);
    expect(isRecord(installedPackage) ? installedPackage.name : undefined).toBe(
      '@typescript/typescript6',
    );
    expect(
      isRecord(installedPackage) &&
        typeof installedPackage.version === 'string' &&
        /^6\./.test(installedPackage.version),
    ).toBe(true);
    expect(tscVersion).toBe('Version 7.0.2');
  });
});
