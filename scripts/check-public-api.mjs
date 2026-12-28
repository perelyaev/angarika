#!/usr/bin/env node
/**
 * Golden-снапшот публичного API публикуемых пакетов.
 *
 * Для каждого exports-подпути импортируется реальный dist-вход и снимается
 * отсортированный список runtime-экспортов. Отдельно из .d.ts снимаются имена
 * type-only экспортов: добавление только типа тоже видно в diff. Изменение
 * должно быть осознанным и допустимым для текущей major-линии.
 *
 * Пакеты только с bin фиксируются как исключение.
 *
 *   node scripts/check-public-api.mjs           # сравнить с golden
 *   node scripts/check-public-api.mjs --update  # перезаписать golden
 *
 * Запускать после `pnpm build`.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GOLDEN = join(ROOT, 'scripts', 'public-api.golden.json');
const PACKAGE_DIRS = [
  join(ROOT, 'packages', 'backend'),
  join(ROOT, 'packages', 'frontend'),
  join(ROOT, 'packages', 'tools'),
];

const update = process.argv.includes('--update');

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function manifestOf(packageDir) {
  const path = join(packageDir, 'package.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

function publishedPackages() {
  const packages = [];

  for (const directory of PACKAGE_DIRS) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const packageDir = join(directory, entry.name);
      const manifest = manifestOf(packageDir);
      if (manifest === null || manifest.private === true) continue;
      packages.push({ packageDir, manifest });
    }
  }

  return packages;
}

function importTarget(value) {
  if (!isRecord(value)) return null;
  const target = typeof value.import === 'string' ? value.import : value.default;
  return typeof target === 'string' ? target : null;
}

/** bin-only пакет: экспортируется только package.json и есть bin. */
function isBinOnly(manifest) {
  const exports = manifest.exports;
  if (!isRecord(exports)) return false;
  const subpaths = Object.keys(exports).filter((key) => key !== './package.json');
  return subpaths.length === 0 && isRecord(manifest.bin);
}

function isVitestRuntimeError(error) {
  return (
    error instanceof Error && error.message.includes('Vitest failed to access its internal state')
  );
}

function declarationOf(resolved) {
  const path = resolved.replace(/\.js$/u, '.d.ts');
  return existsSync(path) ? path : null;
}

/** `export *` не даёт перечислить имена: такой вход нельзя снимать golden-ом. */
function hasStarExport(resolved) {
  const path = declarationOf(resolved);
  if (path === null) return false;
  return /export\s*\*\s*(?:as\s+[A-Za-z_$][\w$]*\s+)?from/u.test(readFileSync(path, 'utf8'));
}

/**
 * Байтовый отпечаток всех публичных .d.ts пакета (нормализованные переводы
 * строк, без sourceMappingURL). Имена экспортов golden уже видит; отпечаток
 * ловит изменение сигнатур/членов интерфейсов, которые имена не различают.
 */
function declarationFingerprint(packageDir) {
  const files = [];
  const walk = (directory, prefix) => {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(path, relativePath);
      else if (entry.name.endsWith('.d.ts')) files.push([relativePath, path]);
    }
  };
  walk(join(packageDir, 'dist'), '');
  if (files.length === 0) return null;
  const hash = createHash('sha256');
  for (const [relativePath, path] of files.sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  )) {
    const text = readFileSync(path, 'utf8')
      .replaceAll('\r\n', '\n')
      .replace(/^\/\/# sourceMappingURL=.*$/gmu, '');
    hash.update(relativePath);
    hash.update('\0');
    hash.update(text);
    hash.update('\0');
  }
  return hash.digest('hex');
}

/** Имена экспортов из .d.ts по AST: строковые шаблоны внутри объектов не считаются экспортами. */
function declarationExports(resolved) {
  const path = declarationOf(resolved);
  if (path === null) return null;
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const runtime = new Set();
  const types = new Set();
  const exported = (node) =>
    ts.canHaveModifiers(node) &&
    ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ===
      true;

  for (const statement of source.statements) {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      if (exported(statement)) types.add(statement.name.text);
    } else if (
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isModuleDeclaration(statement)
    ) {
      if (exported(statement) && statement.name !== undefined && ts.isIdentifier(statement.name)) {
        runtime.add(statement.name.text);
      }
    } else if (ts.isVariableStatement(statement) && exported(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) runtime.add(declaration.name.text);
      }
    } else if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause === undefined || !ts.isNamedExports(statement.exportClause))
        continue;
      for (const element of statement.exportClause.elements) {
        const name = element.name.text;
        if (statement.isTypeOnly || element.isTypeOnly) types.add(name);
        else runtime.add(name);
      }
    }
  }
  return { runtime: [...runtime].sort(), types: [...types].sort() };
}

async function snapshot() {
  const runtime = {};
  const types = {};
  const declarations = {};
  const problems = [];

  for (const { packageDir, manifest } of publishedPackages()) {
    const name = manifest.name;

    if (isBinOnly(manifest)) {
      runtime[name] = { binOnly: true };
      continue;
    }

    if (!isRecord(manifest.exports) || !('.' in manifest.exports)) {
      problems.push(`${name}: нет библиотечного exports["."] и это не bin-only пакет`);
      continue;
    }

    const entryRuntime = {};
    const entryTypes = {};

    for (const [subpath, value] of Object.entries(manifest.exports)) {
      if (subpath === './package.json') continue;
      const target = importTarget(value);
      if (target === null) {
        // CSS-ассет — не JS-вход; его наличие проверяет check:packages.
        if (typeof value === 'string' && /\.css$/u.test(value)) continue;
        problems.push(`${name}: exports["${subpath}"] без import/default`);
        continue;
      }
      const resolved = resolve(packageDir, target);
      if (!existsSync(resolved)) {
        problems.push(`${name}: exports["${subpath}"] не собран: ${target}`);
        continue;
      }
      if (hasStarExport(resolved)) {
        problems.push(
          `${name}: exports["${subpath}"] использует export * — golden не может перечислить имена`,
        );
        continue;
      }

      try {
        const module = await import(pathToFileURL(resolved).href);
        entryRuntime[subpath] = Object.keys(module).sort();
      } catch (error) {
        // Контракт-сьюты импортируют vitest и падают вне тест-раннера.
        const declarations = declarationExports(resolved);
        const names = isVitestRuntimeError(error) ? (declarations?.runtime ?? null) : null;
        if (names === null || names.length === 0) {
          problems.push(
            `${name}: exports["${subpath}"] падает при импорте: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          continue;
        }
        entryRuntime[subpath] = names;
      }

      const declaredTypes = declarationExports(resolved)?.types ?? [];
      if (declaredTypes.length > 0) entryTypes[subpath] = declaredTypes;
    }

    runtime[name] = entryRuntime;
    if (Object.keys(entryTypes).length > 0) types[name] = entryTypes;
    const fingerprint = declarationFingerprint(packageDir);
    if (fingerprint !== null) declarations[name] = fingerprint;
  }

  return { runtime, types, declarations, problems };
}

function diffMap(golden, current, label) {
  const changes = [];
  const names = new Set([...Object.keys(golden), ...Object.keys(current)]);

  for (const name of [...names].sort()) {
    const before = golden[name];
    const after = current[name];
    if (before === undefined) {
      changes.push(`+ ${label} пакет ${name}`);
      continue;
    }
    if (after === undefined) {
      changes.push(`- ${label} пакет ${name}`);
      continue;
    }
    if (before.binOnly === true || after.binOnly === true) {
      if (Boolean(before.binOnly) !== Boolean(after.binOnly)) {
        changes.push(`~ ${name}: binOnly ${String(before.binOnly)} → ${String(after.binOnly)}`);
      }
      continue;
    }

    const subpaths = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const subpath of [...subpaths].sort()) {
      const oldExports = before[subpath];
      const newExports = after[subpath];
      if (oldExports === undefined) {
        changes.push(`+ ${label} ${name} "${subpath}"`);
        continue;
      }
      if (newExports === undefined) {
        changes.push(`- ${label} ${name} "${subpath}"`);
        continue;
      }
      const oldSet = new Set(oldExports);
      const newSet = new Set(newExports);
      for (const item of newExports) {
        if (!oldSet.has(item)) changes.push(`+ ${label} ${name} "${subpath}" → ${item}`);
      }
      for (const item of oldExports) {
        if (!newSet.has(item)) changes.push(`- ${label} ${name} "${subpath}" → ${item}`);
      }
    }
  }

  return changes;
}

function diffDeclarations(golden, current) {
  const changes = [];
  const names = new Set([...Object.keys(golden), ...Object.keys(current)]);
  for (const name of [...names].sort()) {
    const before = golden[name];
    const after = current[name];
    if (before === undefined) changes.push(`+ type-signatures пакет ${name}`);
    else if (after === undefined) changes.push(`- type-signatures пакет ${name}`);
    else if (before !== after) changes.push(`~ type-signatures ${name}: .d.ts изменились`);
  }
  return changes;
}

const { runtime, types, declarations, problems } = await snapshot();

if (problems.length > 0) {
  console.error(`public API: найдено проблем — ${String(problems.length)}`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exitCode = 1;
} else if (update) {
  writeFileSync(GOLDEN, `${JSON.stringify({ runtime, types, declarations }, null, 2)}\n`);
  const packages = Object.keys(runtime).length;
  console.log(
    `public API: golden обновлён — ${String(packages)} пакетов → ${relative(ROOT, GOLDEN)}`,
  );
} else if (!existsSync(GOLDEN)) {
  console.error(`public API: нет golden ${relative(ROOT, GOLDEN)}; выполните --update`);
  process.exitCode = 1;
} else {
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
  const changes = [
    ...diffMap(golden.runtime ?? {}, runtime, 'runtime'),
    ...diffMap(golden.types ?? {}, types, 'type'),
    ...diffDeclarations(golden.declarations ?? {}, declarations),
  ];

  if (changes.length > 0) {
    console.error(`public API: публичный API изменился — ${String(changes.length)} строк:`);
    for (const change of changes) console.error(`- ${change}`);
    console.error('Если изменение осознанное: node scripts/check-public-api.mjs --update');
    process.exitCode = 1;
  } else {
    console.log(`public API: ${String(Object.keys(runtime).length)} пакетов — OK`);
  }
}
