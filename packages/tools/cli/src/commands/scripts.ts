import { spawn, type ChildProcess } from 'node:child_process';
import { join, resolve } from 'node:path';
import { CliError, ExitCode, UsageError, errorMessage } from '../errors.js';
import { defineCommand, type Command, type CommandContext } from '../types.js';
import {
  detectPackageManager,
  fileExists,
  findProjectManifest,
  hasLockfile,
  readJsonFile,
  type PackageManager,
  type ProjectManifest,
} from '../project.js';
import { isRecord } from '../util.js';
import { assertNoRouteConflicts } from '../route-scan.js';
import { buildProjectPagesIfDeclared } from '../pages.js';

export type ScriptName = 'dev' | 'build' | 'start';

export interface ScriptPlan {
  readonly script: ScriptName;
  /** true — скрипта в package.json нет, команда собрана из fallback. */
  readonly fallback: boolean;
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** Доп. переменные окружения процесса (у `dev --port/--host`: PORT/HOST). */
  readonly env?: Readonly<Record<string, string>>;
}

/** План в параллельном запуске `dev --web`: backend и web. */
export interface ParallelPlan extends ScriptPlan {
  readonly role: 'backend' | 'web';
}

const WEB_DIR = 'web';
const WEB_HINT = 'Добавьте фронтенд: angarika add render react|vue';

async function firstExistingFile(
  directory: string,
  candidates: readonly string[],
): Promise<string | null> {
  for (const candidate of candidates) {
    if (candidate === '') continue;
    const path = resolve(directory, candidate);
    if (await fileExists(path)) return path;
  }

  return null;
}

function mainField(project: ProjectManifest): string | null {
  const main = project.manifest.main;
  return typeof main === 'string' ? main : null;
}

async function devFallback(project: ProjectManifest): Promise<ScriptPlan> {
  const main = mainField(project);
  const entry = await firstExistingFile(project.dir, [
    'src/server.ts',
    'src/server.mts',
    'src/app.ts',
    ...(main === null ? [] : [main]),
  ]);

  if (entry === null) {
    throw new CliError(
      'script "dev" не найден и fallback недоступен: нет src/server.ts, src/app.ts ' +
        'или поля main в package.json',
    );
  }

  return {
    script: 'dev',
    fallback: true,
    executable: process.execPath,
    args: ['--watch', entry],
    cwd: project.dir,
  };
}

async function buildFallback(project: ProjectManifest): Promise<ScriptPlan> {
  if (!(await fileExists(join(project.dir, 'tsconfig.json')))) {
    throw new CliError('script "build" не найден и tsconfig.json отсутствует — нечего собирать');
  }

  const tsc = await firstExistingFile(project.dir, ['node_modules/typescript/bin/tsc']);
  if (tsc === null) {
    throw new CliError(
      'script "build" не найден, а typescript не установлен в проекте: ' +
        'добавьте devDependency typescript или script build',
    );
  }

  return {
    script: 'build',
    fallback: true,
    executable: process.execPath,
    args: [tsc, '-p', 'tsconfig.json'],
    cwd: project.dir,
  };
}

async function startFallback(project: ProjectManifest): Promise<ScriptPlan> {
  const main = mainField(project);
  const entry = await firstExistingFile(project.dir, [
    ...(main === null ? [] : [main]),
    'dist/server.js',
    'dist/server.mjs',
  ]);

  if (entry === null) {
    throw new CliError(
      'script "start" не найден и fallback недоступен: нет поля main или dist/server.js — ' +
        'сначала соберите проект',
    );
  }

  return {
    script: 'start',
    fallback: true,
    executable: process.execPath,
    args: [entry],
    cwd: project.dir,
  };
}

/** План запуска: script из package.json, иначе безопасный fallback. */
export async function resolveScriptPlan(
  script: ScriptName,
  project: ProjectManifest,
): Promise<ScriptPlan> {
  const scripts = project.manifest.scripts;
  const declared =
    typeof scripts === 'object' && scripts !== null && !Array.isArray(scripts)
      ? (scripts as Record<string, unknown>)[script]
      : undefined;

  if (typeof declared === 'string') {
    const packageManager = await detectPackageManager(project.dir);
    return {
      script,
      fallback: false,
      executable: packageManager,
      args: ['run', script],
      cwd: project.dir,
    };
  }

  if (script === 'dev') return devFallback(project);
  if (script === 'build') return buildFallback(project);

  return startFallback(project);
}

export function formatScriptPlan(plan: ScriptPlan): string {
  return [plan.executable, ...plan.args].join(' ');
}

function withEnv(plan: ScriptPlan, env: Readonly<Record<string, string>> | undefined): ScriptPlan {
  return env === undefined ? plan : { ...plan, env };
}

function devEnv(
  port: number | undefined,
  host: string | undefined,
): Readonly<Record<string, string>> | undefined {
  if (port === undefined && host === undefined) return undefined;

  return {
    ...(port === undefined ? {} : { PORT: String(port) }),
    ...(host === undefined ? {} : { HOST: host }),
  };
}

function parsePort(value: string | boolean | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new UsageError('dev: --port требует значение');

  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new UsageError(`dev: недопустимый --port "${value}" (ожидается 1..65535)`);
  }

  return port;
}

function parseHost(value: string | boolean | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new UsageError('dev: --host требует значение');

  const host = value.trim();
  if (host === '') throw new UsageError('dev: --host не может быть пустым');

  return host;
}

/** Менеджер пакетов web/: свой lock-файл в web/ важнее корневого. */
async function detectWebPackageManager(projectDir: string): Promise<PackageManager> {
  const webDir = join(projectDir, WEB_DIR);

  return (await hasLockfile(webDir))
    ? detectPackageManager(webDir)
    : detectPackageManager(projectDir);
}

function webRunArgs(packageManager: PackageManager): readonly string[] {
  switch (packageManager) {
    case 'pnpm':
      return ['--dir', WEB_DIR, 'run', 'dev'];
    case 'yarn':
    case 'bun':
      return ['--cwd', WEB_DIR, 'run', 'dev'];
    default:
      return ['--prefix', WEB_DIR, 'run', 'dev'];
  }
}

/**
 * План web-процесса: `web/package.json` должен существовать и объявлять
 * script "dev" (у `add render` это `vite`). Иначе — exit 3 с подсказкой.
 */
async function resolveWebPlan(project: ProjectManifest): Promise<ScriptPlan> {
  const manifestPath = join(project.dir, WEB_DIR, 'package.json');

  if (!(await fileExists(manifestPath))) {
    throw new CliError(
      `dev --web: ${WEB_DIR}/package.json не найден. ${WEB_HINT}`,
      ExitCode.NoConfig,
    );
  }

  const parsed = await readJsonFile(manifestPath);
  if (!isRecord(parsed)) {
    throw new CliError(
      `dev --web: ${WEB_DIR}/package.json должен содержать объект`,
      ExitCode.NoConfig,
    );
  }

  const scripts = isRecord(parsed.scripts) ? parsed.scripts : {};
  const dev = scripts.dev;
  if (typeof dev !== 'string' || dev.trim() === '') {
    throw new CliError(
      `dev --web: в ${WEB_DIR}/package.json нет script "dev". ${WEB_HINT}`,
      ExitCode.NoConfig,
    );
  }

  const packageManager = await detectWebPackageManager(project.dir);

  return {
    script: 'dev',
    fallback: false,
    executable: packageManager,
    args: webRunArgs(packageManager),
    cwd: project.dir,
  };
}

function runSinglePlan(plan: ScriptPlan, context: CommandContext): Promise<number> {
  return new Promise<number>((resolvePromise) => {
    let settled = false;
    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      resolvePromise(code);
    };

    const child = spawn(plan.executable, [...plan.args], {
      cwd: plan.cwd,
      stdio: 'inherit',
      // На Windows pnpm/npm — .cmd: Node 24 не запускает их без shell.
      shell: process.platform === 'win32',
      env: { ...process.env, ...(plan.env ?? {}) },
    });

    if (context.signal.aborted) {
      child.kill('SIGINT');
      finish(ExitCode.Interrupted);
      return;
    }

    const onAbort = (): void => {
      child.kill('SIGINT');
      finish(ExitCode.Interrupted);
    };
    context.signal.addEventListener('abort', onAbort, { once: true });

    child.on('error', (error) => {
      context.signal.removeEventListener('abort', onAbort);
      context.io.err(
        `${plan.script}: не удалось запустить ${plan.executable}: ${errorMessage(error)}`,
      );
      finish(ExitCode.Error);
    });

    child.on('close', (code, signal) => {
      context.signal.removeEventListener('abort', onAbort);
      finish(code ?? (signal === 'SIGINT' ? ExitCode.Interrupted : ExitCode.Error));
    });
  });
}

async function executePlan(
  script: ScriptName,
  plan: ScriptPlan,
  context: CommandContext,
): Promise<number> {
  if (context.options['dry-run'] === true) {
    if (context.io.json) {
      context.io.outJson({ command: script, ...plan });
    } else {
      const fallback = plan.fallback ? ' (fallback)' : '';
      context.io.out(`would run${fallback}: ${formatScriptPlan(plan)}`);
    }
    return ExitCode.Ok;
  }

  if (context.io.json) {
    // stdout отдан дочернему процессу: метаданные — только в stderr.
    context.io.err(JSON.stringify({ command: script, plan }, null, 2));
  }

  return runSinglePlan(plan, context);
}

// --- Параллельный запуск dev --web -----------------------------------------

interface ChildOutcome {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly failedToStart: boolean;
}

interface RunningChild {
  readonly plan: ParallelPlan;
  readonly child: ChildProcess;
  readonly outcome: Promise<ChildOutcome>;
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolveDelay) => {
    setTimeout(resolveDelay, ms).unref();
  });
}

function spawnParallel(plan: ParallelPlan, context: CommandContext): RunningChild {
  const child = spawn(plan.executable, [...plan.args], {
    cwd: plan.cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...(plan.env ?? {}) },
    // POSIX: своя process group, чтобы гасить всё дерево через kill(-pid).
    ...(process.platform === 'win32' ? {} : { detached: true }),
  });

  const outcome = new Promise<ChildOutcome>((resolveOutcome) => {
    let done = false;
    const finish = (value: ChildOutcome): void => {
      if (done) return;
      done = true;
      resolveOutcome(value);
    };

    child.once('error', (error) => {
      context.io.err(
        `dev --web: не удалось запустить ${plan.role} (${plan.executable}): ${errorMessage(error)}`,
      );
      finish({ code: ExitCode.Error, signal: null, failedToStart: true });
    });

    child.once('exit', (code, signal) => {
      finish({ code, signal: signal ?? null, failedToStart: false });
    });
  });

  return { plan, child, outcome };
}

async function taskkillTree(pid: number): Promise<void> {
  await new Promise<void>((resolveKill) => {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    killer.once('error', () => {
      resolveKill();
    });
    killer.once('close', () => {
      resolveKill();
    });
  });
}

/** Погасить дерево процесса: taskkill /T /F на Windows, SIGTERM группе на POSIX. */
async function killTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;

  if (process.platform === 'win32') {
    await taskkillTree(pid);
    return;
  }

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      // Процесс уже завершился между проверкой и kill.
    }
  }
}

/** Форс-добивание дерева, если после таймаута оно ещё живо. */
function forceKillTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;

  if (process.platform === 'win32') {
    void taskkillTree(pid);
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // Процесс уже завершился.
    }
  }
}

function forwardSignal(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;

  if (process.platform === 'win32') {
    // На Windows сигналов нет: дерево гасится taskkill /T /F.
    void taskkillTree(pid);
    return;
  }

  try {
    process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Процесс уже завершился.
    }
  }
}

async function waitOutcome(entry: RunningChild, timeoutMs: number): Promise<ChildOutcome> {
  const outcome = await Promise.race([entry.outcome, delay(timeoutMs).then(() => null)]);
  if (outcome !== null) return outcome;

  forceKillTree(entry.child);
  const remaining = await Promise.race([entry.outcome, delay(2_000).then(() => null)]);

  return remaining ?? { code: null, signal: null, failedToStart: false };
}

/**
 * Параллельный backend + web:
 * - SIGINT/SIGTERM обоим, дождаться обоих, вернуть 130;
 * - если один процесс завершился сам — погасить второго деревом и вернуть
 *   именно его код (0 тоже считается: второй уже не нужен).
 */
async function runParallel(
  plans: readonly ParallelPlan[],
  context: CommandContext,
): Promise<number> {
  const running = plans.map((plan) => spawnParallel(plan, context));

  const state: { stopRequested: NodeJS.Signals | null } = { stopRequested: null };
  let resolveStop: ((signal: NodeJS.Signals) => void) | undefined;
  const stopPromise = new Promise<NodeJS.Signals>((resolveStopPromise) => {
    resolveStop = resolveStopPromise;
  });

  const requestStop = (signal: NodeJS.Signals): void => {
    if (state.stopRequested !== null) return;
    state.stopRequested = signal;
    resolveStop?.(signal);
  };

  const onAbort = (): void => {
    // Дать отработать обработчику SIGINT/SIGTERM: он знает точный сигнал.
    setImmediate(() => {
      requestStop('SIGTERM');
    });
  };
  const onSigint = (): void => {
    requestStop('SIGINT');
  };
  const onSigterm = (): void => {
    requestStop('SIGTERM');
  };

  context.signal.addEventListener('abort', onAbort, { once: true });
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);

  try {
    const exits = running.map((entry) =>
      entry.outcome.then((outcome) => ({ kind: 'exit' as const, entry, outcome })),
    );
    const stop = stopPromise.then((signal) => ({ kind: 'stop' as const, signal }));
    const winner = await Promise.race([...exits, stop]);

    if (winner.kind === 'stop') {
      for (const entry of running) forwardSignal(entry.child, winner.signal);
      await Promise.all(running.map((entry) => waitOutcome(entry, 10_000)));
      return ExitCode.Interrupted;
    }

    const others = running.filter((entry) => entry !== winner.entry);
    await Promise.all(others.map((entry) => killTree(entry.child)));
    await Promise.all(others.map((entry) => waitOutcome(entry, 10_000)));

    if (winner.outcome.failedToStart) return ExitCode.Error;

    return winner.outcome.code ?? ExitCode.Error;
  } finally {
    context.signal.removeEventListener('abort', onAbort);
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
  }
}

/**
 * dev/build/start делегируют script из package.json проекта (через его
 * package manager), а при его отсутствии собирают безопасный fallback.
 * `--dry-run` показывает план, `--json` пишет план в stderr, не ломая stdout.
 */
export function createScriptCommand(script: ScriptName): Command {
  return defineCommand({
    name: script,
    description:
      script === 'dev'
        ? 'Запустить проект в watch-режиме (script "dev" или node --watch)'
        : script === 'build'
          ? 'Собрать проект (script "build" или tsc)'
          : 'Запустить собранный проект (script "start" или node dist/server.js)',
    run: async (context) => {
      const project = await findProjectManifest(context.cwd);
      if (project === null) {
        throw new CliError(`${script}: package.json не найден в ${context.cwd} и выше`);
      }

      if (script === 'build') {
        await assertNoRouteConflicts(project.dir);
        // Страницы собираются до основного build-скрипта: он может ожидать
        // готовые .angarika/pages. Пакет не установлен — шаг просто пропускается.
        await buildProjectPagesIfDeclared(project);
      }

      const plan = await resolveScriptPlan(script, project);
      return executePlan(script, plan, context);
    },
  });
}

/**
 * `dev`: один backend-процесс. С `--web` — параллельно backend и Vite из
 * `web/`; web-порт остаётся за Vite, backend получает PORT/HOST через env.
 */
export function createDevCommand(): Command {
  return defineCommand({
    name: 'dev',
    description: 'Запустить проект в watch-режиме; --web — ещё и web/ (Vite) параллельно',
    options: [
      {
        name: 'web',
        flags: ['--web'],
        type: 'boolean',
        description: 'Параллельно запустить web/ (npm/pnpm/yarn run dev)',
      },
      {
        name: 'port',
        flags: ['--port'],
        type: 'string',
        description: 'Порт backend через env PORT (например 3001)',
      },
      {
        name: 'host',
        flags: ['--host'],
        type: 'string',
        description: 'Host backend через env HOST (например 0.0.0.0)',
      },
    ],
    run: async (context) => {
      const project = await findProjectManifest(context.cwd);
      if (project === null) {
        throw new CliError(`dev: package.json не найден в ${context.cwd} и выше`);
      }

      const port = parsePort(context.options.port);
      const host = parseHost(context.options.host);
      const backend = withEnv(await resolveScriptPlan('dev', project), devEnv(port, host));

      if (context.options.web !== true) {
        return executePlan('dev', backend, context);
      }

      const web = await resolveWebPlan(project);

      if (context.options['dry-run'] === true) {
        if (context.io.json) {
          context.io.outJson({ command: 'dev', mode: 'dry-run', backend, web });
        } else {
          context.io.out(`would run backend: ${formatScriptPlan(backend)}`);
          context.io.out(`would run web: ${formatScriptPlan(web)}`);
        }
        return ExitCode.Ok;
      }

      if (context.io.json) {
        context.io.err(JSON.stringify({ command: 'dev', mode: 'run', backend, web }, null, 2));
      }

      return runParallel(
        [
          { ...backend, role: 'backend' },
          { ...web, role: 'web' },
        ],
        context,
      );
    },
  });
}
