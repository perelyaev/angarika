import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ExitCode, errorMessage } from '../errors.js';
import { paint } from '../io.js';
import { loadApp } from '../config.js';
import {
  directoryExists,
  findProjectManifest,
  findUpFile,
  parseJsonc,
  readDependencies,
  readInstalledVersion,
  readTextFile,
  fileExists,
  type ProjectManifest,
} from '../project.js';
import { findTopLevelServerStart } from '../scan.js';
import { satisfiesRange, versionFromRange } from '../version.js';
import { defineCommand, type AppLike, type Command, type LoadedConfig } from '../types.js';
import { displayPath, isRecord } from '../util.js';
import { requireConfig } from './shared.js';

export type DoctorStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheckResult {
  readonly id: string;
  readonly status: DoctorStatus;
  readonly detail: string;
}

export interface DoctorReport {
  readonly checks: readonly DoctorCheckResult[];
  readonly summary: { readonly pass: number; readonly warn: number; readonly fail: number };
}

const GENERATOR_PACKAGES = [
  '@angarika/client-generator',
  '@angarika/openapi',
  '@angarika/mcp',
] as const;

const GENERATED_DIRS = ['src/generated', 'generated', 'frontend/api/generated'] as const;

const MIN_NODE_MAJOR = 24;

function result(id: string, status: DoctorStatus, detail: string): DoctorCheckResult {
  return { id, status, detail };
}

function checkNode(project: ProjectManifest | null): DoctorCheckResult {
  const current = process.versions.node;
  const major = Number.parseInt(current.split('.')[0] ?? '', 10);

  if (Number.isInteger(major) && major < MIN_NODE_MAJOR) {
    return result(
      'node',
      'fail',
      `node ${process.version}: CLI требует Node >= ${String(MIN_NODE_MAJOR)}`,
    );
  }

  const engines =
    project !== null && isRecord(project.manifest.engines)
      ? project.manifest.engines.node
      : undefined;

  if (typeof engines !== 'string') {
    return result('node', 'warn', `node ${process.version}: engines.node не задан в package.json`);
  }

  const satisfies = satisfiesRange(current, engines);
  if (satisfies === null) {
    return result(
      'node',
      'warn',
      `node ${process.version}: диапазон engines "${engines}" не распознан`,
    );
  }
  if (!satisfies) {
    return result(
      'node',
      'fail',
      `node ${process.version} не удовлетворяет engines.node "${engines}"`,
    );
  }

  return result('node', 'pass', `node ${process.version} соответствует engines.node "${engines}"`);
}

async function checkTsconfig(config: LoadedConfig): Promise<DoctorCheckResult> {
  const tsconfigPath = await findUpFile(config.dir, 'tsconfig.json');
  if (tsconfigPath === null) {
    return result('tsconfig', 'warn', 'tsconfig.json не найден — strict-режим не проверен');
  }

  let parsed: unknown;
  try {
    parsed = parseJsonc(await readTextFile(tsconfigPath));
  } catch (error) {
    return result(
      'tsconfig',
      'fail',
      `${displayPath(tsconfigPath, config.dir)}: не удалось разобрать (${errorMessage(error)})`,
    );
  }

  if (!isRecord(parsed)) {
    return result('tsconfig', 'fail', `${displayPath(tsconfigPath, config.dir)}: ожидается объект`);
  }

  const compilerOptions = isRecord(parsed.compilerOptions) ? parsed.compilerOptions : null;
  const strict = compilerOptions === null ? undefined : compilerOptions.strict;
  const extendsField = parsed.extends;

  if (strict === true) {
    return result('tsconfig', 'pass', `${displayPath(tsconfigPath, config.dir)}: strict включён`);
  }
  if (strict === false) {
    return result('tsconfig', 'fail', `${displayPath(tsconfigPath, config.dir)}: strict выключен`);
  }
  if (typeof extendsField === 'string') {
    return result(
      'tsconfig',
      'warn',
      `${displayPath(tsconfigPath, config.dir)}: strict наследуется через extends — проверьте базовый конфиг`,
    );
  }

  return result('tsconfig', 'fail', `${displayPath(tsconfigPath, config.dir)}: strict не включён`);
}

function checkApp(app: AppLike | null, appError: string | null): DoctorCheckResult {
  if (app === null) {
    return result('app', 'fail', appError ?? 'app-модуль не загрузился');
  }

  try {
    const routes = app.routes();
    return result('app', 'pass', `app загружен без server, маршрутов: ${String(routes.length)}`);
  } catch (error) {
    return result('app', 'fail', `app.routes() упал: ${errorMessage(error)}`);
  }
}

async function checkTopLevelListen(config: LoadedConfig): Promise<DoctorCheckResult> {
  const appPath = resolve(config.dir, config.config.app);

  if (!(await fileExists(appPath))) {
    return result('listen', 'warn', `app-модуль не найден: ${displayPath(appPath, config.dir)}`);
  }

  let source: string;
  try {
    source = await readFile(appPath, 'utf8');
  } catch (error) {
    return result('listen', 'warn', `не удалось прочитать app-модуль: ${errorMessage(error)}`);
  }

  const start = findTopLevelServerStart(source);
  if (start !== null) {
    return result(
      'listen',
      'fail',
      `${displayPath(appPath, config.dir)}:${String(start.line)} — ${start.kind}(...) на верхнем ` +
        'уровне; перенесите запуск в src/server.ts',
    );
  }

  return result('listen', 'pass', 'top-level listen/serve не найден');
}

async function checkPackages(
  project: ProjectManifest | null,
  dependencies: Readonly<Record<string, string>>,
): Promise<DoctorCheckResult> {
  const names = Object.keys(dependencies)
    .filter((name) => name.startsWith('@angarika/'))
    .sort();

  if (names.length === 0) {
    return result('packages', 'fail', 'в package.json нет зависимостей @angarika/*');
  }

  if (dependencies['@angarika/core'] === undefined) {
    return result('packages', 'fail', '@angarika/core отсутствует в зависимостях');
  }

  const notes: string[] = [];
  const versions = new Set<string>();
  for (const name of names) {
    const range = dependencies[name];
    if (range === undefined) continue;

    const version = versionFromRange(range);
    if (version === null) notes.push(`${name}: не удалось разобрать "${range}"`);
    else versions.add(version);
  }

  if (versions.size > 1) {
    notes.push(`версии @angarika/* расходятся: ${[...versions].sort().join(', ')}`);
  }

  if (project !== null) {
    let installed = 0;
    for (const name of names) {
      const range = dependencies[name];
      if (range === undefined) continue;

      const version = await readInstalledVersion(project.dir, name);
      if (version === null) continue;
      installed += 1;

      const satisfies = satisfiesRange(version, range);
      if (satisfies === false) notes.push(`${name}: установлен ${version}, ожидается ${range}`);
      if (satisfies === null) notes.push(`${name}: диапазон "${range}" не проверен`);
    }

    if (installed === 0) {
      notes.push('зависимости не установлены: node_modules/@angarika пуст — запустите install');
    }
  }

  if (notes.length > 0) {
    return result('packages', 'warn', notes.join('; '));
  }

  return result(
    'packages',
    'pass',
    `${String(names.length)} пакет(ов) @angarika/*, версии согласованы`,
  );
}

function checkWebsocket(
  app: AppLike | null,
  appError: string | null,
  dependencies: Readonly<Record<string, string>>,
): DoctorCheckResult {
  if (app === null) {
    return result(
      'websocket',
      'warn',
      `app не загружен, WS-роуты не проверены: ${appError ?? 'неизвестная ошибка'}`,
    );
  }

  let hasWebSocketRoutes: boolean;
  try {
    hasWebSocketRoutes = app.routes().some((route) => route.method.toUpperCase() === 'WS');
  } catch (error) {
    return result('websocket', 'warn', `app.routes() упал: ${errorMessage(error)}`);
  }

  if (!hasWebSocketRoutes && typeof app.hasWebSocketRoutes === 'function') {
    try {
      hasWebSocketRoutes = app.hasWebSocketRoutes();
    } catch {
      // Наличие WS-роутов уже проверено по IR; ошибка хелпера не критична.
    }
  }

  const hasTransport = dependencies['@angarika/websocket'] !== undefined;

  if (hasWebSocketRoutes && !hasTransport) {
    return result(
      'websocket',
      'fail',
      'есть WS-роуты, но @angarika/websocket не в зависимостях: сервер не сможет их обслужить',
    );
  }
  if (!hasWebSocketRoutes && hasTransport) {
    return result('websocket', 'warn', '@angarika/websocket установлен, но WS-роутов в IR нет');
  }
  if (hasWebSocketRoutes) {
    return result('websocket', 'pass', 'WS-роуты есть, транспорт @angarika/websocket подключён');
  }

  return result('websocket', 'pass', 'WS-роуты не используются');
}

async function existingGeneratedDirs(projectDir: string): Promise<string[]> {
  const found: string[] = [];
  for (const dir of GENERATED_DIRS) {
    if (await directoryExists(join(projectDir, dir))) found.push(dir);
  }

  return found;
}

async function checkGenerators(
  project: ProjectManifest | null,
  dependencies: Readonly<Record<string, string>>,
): Promise<DoctorCheckResult> {
  const present = GENERATOR_PACKAGES.filter((name) => dependencies[name] !== undefined);
  const artifacts = project === null ? [] : await existingGeneratedDirs(project.dir);

  if (present.length === 0 && artifacts.length === 0) {
    return result('generators', 'pass', 'генераторы не используются');
  }

  if (present.length === 0) {
    return result(
      'generators',
      'warn',
      `найдены артефакты ${artifacts.join(', ')}, но пакет-генератор не подключён`,
    );
  }

  const scripts =
    project !== null && isRecord(project.manifest.scripts) ? project.manifest.scripts : null;
  const hasGenerateScript = scripts !== null && typeof scripts.generate === 'string';

  const details = [`пакеты: ${present.join(', ')}`];
  if (!hasGenerateScript) details.push('в package.json нет script "generate"');

  return result('generators', hasGenerateScript ? 'pass' : 'warn', details.join('; '));
}

async function collectChecks(config: LoadedConfig): Promise<DoctorCheckResult[]> {
  const project = await findProjectManifest(config.dir);
  const dependencies = project === null ? {} : readDependencies(project.manifest);

  let app: AppLike | null = null;
  let appError: string | null = null;
  try {
    app = (await loadApp(config)).app;
  } catch (error) {
    appError = errorMessage(error);
  }

  return [
    checkNode(project),
    await checkTsconfig(config),
    checkApp(app, appError),
    await checkTopLevelListen(config),
    await checkPackages(project, dependencies),
    checkWebsocket(app, appError, dependencies),
    await checkGenerators(project, dependencies),
  ];
}

/** Чистая сборка отчёта: используется командой и тестами. */
export async function collectDoctorReport(config: LoadedConfig): Promise<DoctorReport> {
  const ignored = new Set(config.config.doctor?.ignore ?? []);
  const checks = (await collectChecks(config)).filter((check) => !ignored.has(check.id));

  let pass = 0;
  let warn = 0;
  let fail = 0;
  for (const check of checks) {
    if (check.status === 'pass') pass += 1;
    else if (check.status === 'warn') warn += 1;
    else fail += 1;
  }

  return { checks, summary: { pass, warn, fail } };
}

export function createDoctorCommand(): Command {
  return defineCommand({
    name: 'doctor',
    description: 'Диагностика проекта: Node, strict TS, app-модуль, зависимости, генераторы',
    requiresConfig: true,
    run: async (context) => {
      const config = requireConfig(context);
      const report = await collectDoctorReport(config);

      if (context.io.json) {
        context.io.outJson(report);
        return report.summary.fail > 0 ? ExitCode.Error : ExitCode.Ok;
      }

      for (const check of report.checks) {
        const label =
          check.status === 'pass'
            ? paint(context.io, 'green', 'PASS')
            : check.status === 'warn'
              ? paint(context.io, 'yellow', 'WARN')
              : paint(context.io, 'red', 'FAIL');
        context.io.out(`${label} ${check.id}: ${check.detail}`);
      }

      const { pass, warn, fail } = report.summary;
      const summary = `${String(pass)} pass, ${String(warn)} warn, ${String(fail)} fail`;
      context.io.out('');
      context.io.out(paint(context.io, fail > 0 ? 'red' : 'green', `doctor: ${summary}`));

      return fail > 0 ? ExitCode.Error : ExitCode.Ok;
    },
  });
}
