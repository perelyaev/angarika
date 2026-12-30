#!/usr/bin/env node
/**
 * Проверяет фактические импорты в dist и манифесты пакетов по матрице слоёв.
 *
 * Это не проверка исходных regex-правил: TypeScript parser читает только
 * import/export declarations, import-equals, import type и динамический
 * import('...'), поэтому строки шаблонов CLI не считаются зависимостями.
 */

import { builtinModules } from 'node:module';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES_DIR = join(ROOT, 'packages');
const errors = [];

function packageDirs() {
  const result = [];
  for (const group of readdirSync(PACKAGES_DIR)) {
    const groupDir = join(PACKAGES_DIR, group);
    if (!statSync(groupDir).isDirectory()) continue;
    for (const name of readdirSync(groupDir)) {
      const dir = join(groupDir, name);
      if (!statSync(dir).isDirectory()) continue;
      try {
        readFileSync(join(dir, 'package.json'));
      } catch {
        continue;
      }
      result.push(dir);
    }
  }
  return result;
}

function collectImports(file, text) {
  const kind = file.endsWith('.d.ts')
    ? ts.ScriptKind.TS
    : file.endsWith('.js')
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const specifiers = new Set();

  const add = (specifier) => {
    if (specifier !== undefined) specifiers.add(specifier);
  };

  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      add(node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression !== undefined &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      add(node.moduleReference.expression.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      add(node.arguments[0].text);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      add(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };

  visit(source);
  return specifiers;
}

function walkDist(dir) {
  const files = [];
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return files;
  }
  for (const entry of entries) {
    const file = join(dir, entry);
    if (statSync(file).isDirectory()) files.push(...walkDist(file));
    else if (entry.endsWith('.js') || entry.endsWith('.d.ts')) files.push(file);
  }
  return files;
}

const packages = packageDirs().map((dir) => {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  return { dir, manifest, name: manifest.name };
});
const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
const coreVersion = byName.get('@angarika/core')?.manifest.version;
if (typeof coreVersion !== 'string') throw new Error('check-layers: @angarika/core не найден');
const CORE_RANGE = `^${coreVersion}`;
const NODE_BUILTINS = new Set(builtinModules);

/**
 * Разрешённые @angarika-импорты в dist. `core` для db разрешён только в
 * файлах подпути feature: корневой index не должен его загружать.
 */
const CORE_BOUND = new Map([
  ['@angarika/client', []],
  ['@angarika/mcp', []],
  ['@angarika/node', []],
  ['@angarika/websocket', ['@angarika/node']],
  ['@angarika/openapi', []],
  ['@angarika/render', []],
]);
const AUTONOMOUS = new Map([
  ['@angarika/core', []],
  ['@angarika/db', []],
  ['@angarika/admin', ['@angarika/settings']],
  ['@angarika/settings', []],
  ['@angarika/hub', ['@angarika/db']],
  ['@angarika/auth', []],
  ['@angarika/mail', []],
  ['@angarika/sqlite', ['@angarika/db']],
  ['@angarika/postgres', ['@angarika/db']],
  ['@angarika/redis', ['@angarika/core', '@angarika/db']],
  ['@angarika/testing', []],
  ['@angarika/pwa', []],
  ['@angarika/react', []],
  ['@angarika/blocks', []],
  ['@angarika/ui', []],
  ['@angarika/console', ['@angarika/admin']],
  ['@angarika/islands', []],
  ['@angarika/html', []],
  ['create-angarika', []],
]);
const TOOLS = new Map([
  ['@angarika/cli', []],
  ['@angarika/approuter', ['@angarika/core']],
]);

function isOptionalCoreFile(packageName, relativePath) {
  if (packageName === '@angarika/hub') {
    return relativePath === 'feature.js' || relativePath === 'feature.d.ts';
  }
  if (packageName === '@angarika/admin') {
    return (
      relativePath === 'feature.js' ||
      relativePath === 'feature.d.ts' ||
      relativePath.startsWith('feature/')
    );
  }
  return (
    packageName === '@angarika/db' &&
    (relativePath === 'feature.js' ||
      relativePath === 'feature.d.ts' ||
      relativePath === 'queue/feature.js' ||
      relativePath === 'queue/feature.d.ts')
  );
}

let internalImports = 0;
for (const pkg of packages) {
  const { name, dir, manifest } = pkg;
  const deps = manifest.dependencies ?? {};
  const peers = manifest.peerDependencies ?? {};
  const dev = manifest.devDependencies ?? {};
  const declared = new Set([...Object.keys(deps), ...Object.keys(peers)]);
  const role = CORE_BOUND.has(name)
    ? 'core-bound'
    : AUTONOMOUS.has(name)
      ? 'autonomous'
      : TOOLS.has(name)
        ? 'tool'
        : null;
  if (role === null) {
    errors.push(`${name}: пакет не описан в матрице слоёв scripts/check-layers.mjs`);
    continue;
  }

  if (name !== '@angarika/cli' && deps['@angarika/core'] !== undefined) {
    errors.push(`${name}: @angarika/core должен быть peerDependency, а не dependency`);
  }
  if (CORE_BOUND.has(name)) {
    if (peers['@angarika/core'] !== CORE_RANGE && peers['@angarika/core'] !== 'workspace:^') {
      errors.push(`${name}: peerDependencies['@angarika/core'] должен быть ${CORE_RANGE}`);
    }
    if (manifest.peerDependenciesMeta?.['@angarika/core']?.optional === true) {
      errors.push(`${name}: core-bound пакет не может делать core необязательным peer`);
    }
    if (dev['@angarika/core'] !== 'workspace:^') {
      errors.push(`${name}: для локальной сборки/тестов нужен devDependency @angarika/core`);
    }
  }
  if (name === '@angarika/db') {
    if (peers['@angarika/core'] !== CORE_RANGE && peers['@angarika/core'] !== 'workspace:^') {
      errors.push(`${name}: peerDependencies['@angarika/core'] должен быть ${CORE_RANGE}`);
    }
    if (manifest.peerDependenciesMeta?.['@angarika/core']?.optional !== true) {
      errors.push(`${name}: core для db обязан быть необязательным peer (./feature)`);
    }
    if (dev['@angarika/core'] !== 'workspace:^') {
      errors.push(`${name}: для локальной сборки/тестов нужен devDependency @angarika/core`);
    }
  }
  if (name === '@angarika/core' && Object.keys(deps).some((dep) => dep.startsWith('@angarika/'))) {
    errors.push(`${name}: ядро не должно зависеть от @angarika-пакетов`);
  }

  const dist = join(dir, 'dist');
  for (const file of walkDist(dist)) {
    const relativePath = relative(dist, file).split(sep).join('/');
    const runtime = file.endsWith('.js');
    const text = readFileSync(file, 'utf8');
    for (const specifier of collectImports(file, text)) {
      const nodeBuiltin = specifier.startsWith('node:') || NODE_BUILTINS.has(specifier);
      if (name === '@angarika/core' && nodeBuiltin) {
        errors.push(`${name}: dist/${relativePath}: node-модуль ${specifier} запрещён в ядре`);
      }
      const internal = specifier.startsWith('@angarika/') || specifier === 'create-angarika';
      if (!internal || specifier === name) continue;
      const importedPackage = specifier.startsWith('@angarika/')
        ? specifier.split('/').slice(0, 2).join('/')
        : specifier;
      if (importedPackage === name) continue;
      internalImports += 1;

      if (!declared.has(importedPackage) && (runtime || role !== 'tool')) {
        errors.push(
          `${name}: dist/${relativePath}: импорт ${specifier} не объявлен в dependencies/peerDependencies`,
        );
      }

      if (role === 'autonomous') {
        const allowed = AUTONOMOUS.get(name);
        const coreFeature =
          importedPackage === '@angarika/core' && isOptionalCoreFile(name, relativePath);
        if (!allowed.includes(importedPackage) && !coreFeature) {
          errors.push(
            `${name}: dist/${relativePath}: автономный пакет не может импортировать ${specifier}`,
          );
        }
      } else if (role === 'core-bound') {
        const allowed = [...CORE_BOUND.get(name), '@angarika/core'];
        if (!allowed.includes(importedPackage)) {
          errors.push(
            `${name}: dist/${relativePath}: импорт ${specifier} не разрешён ролью core-bound (${allowed.join(', ')})`,
          );
        }
      } else if (role === 'tool' && runtime && !declared.has(importedPackage)) {
        errors.push(
          `${name}: dist/${relativePath}: runtime-импорт ${specifier} должен быть в dependencies/peerDependencies`,
        );
      }
    }
  }
}

if (errors.length > 0) {
  console.error('check:layers: ошибки матрицы слоёв:');
  for (const error of errors) console.error(`  - ${error}`);
  process.exitCode = 1;
} else {
  console.log(
    `layers: OK — ${packages.length} пакетов; core-bound: ${CORE_BOUND.size}, ` +
      `autonomous: ${AUTONOMOUS.size}, tools: ${TOOLS.size}; проверено импортов: ${internalImports}`,
  );
}
