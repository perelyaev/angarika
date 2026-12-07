import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { CliError, ExitCode, errorMessage } from '../errors.js';
import { defineCommand, type Command, type CommandContext } from '../types.js';
import {
  detectPackageManager,
  fileExists,
  findProjectManifest,
  type ProjectManifest,
} from '../project.js';

export type ScriptName = 'dev' | 'build' | 'start';

export interface ScriptPlan {
  readonly script: ScriptName;
  /** true — скрипта в package.json нет, команда собрана из fallback. */
  readonly fallback: boolean;
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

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

function runChild(plan: ScriptPlan, context: CommandContext): Promise<number> {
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

      const plan = await resolveScriptPlan(script, project);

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

      return runChild(plan, context);
    },
  });
}
