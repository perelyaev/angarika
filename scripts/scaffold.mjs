#!/usr/bin/env node
/**
 * Scaffold нового пакета в монорепе: package.json, tsconfig, src, тест.
 *
 * Использование:
 *   node scripts/scaffold.mjs cache [--desc "Кэш"] [--out packages/backend]
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const name = argv.find((argument) => !argument.startsWith('--'));
  const descIndex = argv.indexOf('--desc');
  const outIndex = argv.indexOf('--out');

  return {
    name,
    description: descIndex >= 0 ? argv[descIndex + 1] : `Пакет ${name ?? ''}`,
    out: outIndex >= 0 ? resolve(argv[outIndex + 1]) : join(ROOT, 'packages', 'backend'),
  };
}

function packageJson(name, description) {
  return {
    name,
    version: '0.1.0',
    private: false,
    description,
    license: 'MIT',
    type: 'module',
    main: 'dist/index.js',
    types: 'dist/index.d.ts',
    exports: {
      '.': {
        types: './dist/index.d.ts',
        import: './dist/index.js',
        default: './dist/index.js',
      },
      './package.json': './package.json',
    },
    files: ['dist'],
    scripts: {
      build: 'tsc -p tsconfig.build.json',
      typecheck: 'tsc --noEmit',
      test: 'vitest run',
    },
    dependencies: { '@angarika/core': 'workspace:*' },
    devDependencies: {
      '@types/node': '^26.6.11',
      typescript: '5.9.3',
      vitest: '3.2.4',
    },
  };
}

const TSCONFIG = {
  compilerOptions: {
    target: 'ES2023',
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    lib: ['ES2023'],
    types: ['node'],
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    declaration: true,
    declarationMap: true,
    sourceMap: true,
    outDir: 'dist',
    rootDir: 'src',
    skipLibCheck: true,
    isolatedModules: true,
    verbatimModuleSyntax: true,
  },
  include: ['src'],
};

const TSCONFIG_BUILD = {
  extends: './tsconfig.json',
  compilerOptions: { noEmit: false },
  exclude: ['src/**/*.test.ts', 'dist'],
};

function main() {
  const { name, description, out } = parseArgs(process.argv.slice(2));

  if (name === undefined) {
    console.error('usage: node scripts/scaffold.mjs <name> [--desc "..."] [--out dir]');
    process.exit(1);
  }

  const dirName = name.replace(/^@angarika\//u, '').replace(/^backend-/u, '');
  const packageName = `@angarika/${dirName}`;
  const dir = join(out, dirName);

  if (existsSync(join(dir, 'package.json'))) {
    throw new Error(`scaffold: ${dir} уже существует`);
  }

  mkdirSync(join(dir, 'src'), { recursive: true });

  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify(packageJson(packageName, description), null, 2)}\n`,
  );
  writeFileSync(join(dir, 'tsconfig.json'), `${JSON.stringify(TSCONFIG, null, 2)}\n`);
  writeFileSync(join(dir, 'tsconfig.build.json'), `${JSON.stringify(TSCONFIG_BUILD, null, 2)}\n`);
  writeFileSync(
    join(dir, 'src', 'index.ts'),
    `/** ${description} */\nexport const VERSION = '0.1.0';\n`,
  );
  writeFileSync(
    join(dir, 'src', 'index.test.ts'),
    `import { describe, expect, it } from 'vitest';\nimport { VERSION } from './index.js';\n\ndescribe('${packageName}', () => {\n  it('экспортирует версию', () => {\n    expect(VERSION).toBe('0.1.0');\n  });\n});\n`,
  );

  console.log(`scaffold: ${packageName} → ${dir}`);
}

main();
