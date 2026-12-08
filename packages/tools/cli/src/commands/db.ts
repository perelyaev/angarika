import { CliError, ExitCode, UsageError, errorMessage } from '../errors.js';
import { renderTable } from '../io.js';
import { defineCommand, type Command, type CommandContext } from '../types.js';
import { displayPath } from '../util.js';
import { requireConfig } from './shared.js';
import {
  discoverDefinitions,
  ensureDatabaseDirectory,
  loadDriverPackage,
  loadMigrationsPackage,
  openMigrationStore,
  requireDirectories,
  resolveDatabaseSettings,
  type DatabaseSettings,
} from '../database.js';
import type { MigrationRunner } from '@angarika/migrations';

type DbKind = 'migrate' | 'status' | 'rollback' | 'seed';

interface PreparedRunner {
  readonly settings: DatabaseSettings;
  readonly runner: MigrationRunner;
  close(): void;
}

/** `db:*` не пишет в БД на status и --dry-run: иначе чтение создаёт файл. */
function isReadOnly(kind: DbKind, context: CommandContext): boolean {
  return kind === 'status' || context.options['dry-run'] === true;
}

async function prepareRunner(kind: DbKind, context: CommandContext): Promise<PreparedRunner> {
  const label = `db:${kind}`;
  const config = requireConfig(context);
  const settings = resolveDatabaseSettings(config, context.env, context.cwd, label);
  const fromDirs = [config.dir, context.cwd];

  const migrationsPackage = await loadMigrationsPackage(fromDirs, label);
  const driverPackage = await loadDriverPackage(settings, fromDirs, label);

  // migrate/status/rollback работают с файлами миграций, seed — с сидами;
  // чужой каталог не обязан существовать.
  const needsMigrations = kind !== 'seed';
  const needsSeeds = kind === 'seed';

  if (needsMigrations) await requireDirectories(settings.migrationsDirs, 'migrations', label);
  if (needsSeeds) await requireDirectories(settings.seedsDirs, 'seeds', label);

  const definitions = await discoverDefinitions(migrationsPackage, settings, {
    withMigrations: needsMigrations,
    withSeeds: needsSeeds,
  });

  const readOnly = isReadOnly(kind, context);
  if (!readOnly) await ensureDatabaseDirectory(settings.filename, label);

  const handle = openMigrationStore(driverPackage, settings, readOnly, label);

  try {
    const runner = new migrationsPackage.MigrationRunner({
      store: handle.store,
      migrations: definitions.migrations,
      seeds: definitions.seeds,
    });

    return {
      settings,
      runner,
      close: () => {
        handle.close();
      },
    };
  } catch (error) {
    handle.close();
    throw error;
  }
}

/** Ошибки миграций — exit 1 с префиксом команды; discovery-ошибки сохраняют код 3. */
function asCliError(label: string, error: unknown): CliError {
  if (error instanceof CliError) return error;

  return new CliError(`${label}: ${errorMessage(error)}`, ExitCode.Error);
}

/**
 * Обёртка команды: готовит стор, исполняет работу, закрывает файл БД и
 * приводит любую ошибку к `CliError` с кодом выхода.
 */
async function runWithRunner(
  kind: DbKind,
  context: CommandContext,
  work: (handle: PreparedRunner) => Promise<number>,
): Promise<number> {
  const label = `db:${kind}`;
  let handle: PreparedRunner | null = null;

  try {
    handle = await prepareRunner(kind, context);
    return await work(handle);
  } catch (error) {
    throw asCliError(label, error);
  } finally {
    handle?.close();
  }
}

function displayFilename(settings: DatabaseSettings, cwd: string): string {
  return settings.filename === ':memory:' ? ':memory:' : displayPath(settings.filename, cwd);
}

function displayDirs(dirs: readonly string[], cwd: string): string {
  return dirs.map((dir) => displayPath(dir, cwd)).join(', ');
}

function parseSteps(value: string | boolean | undefined): number {
  if (value === undefined) return 1;
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/u.test(value)) {
    throw new UsageError('--steps принимает положительное целое число, например --steps 2');
  }

  return Number(value);
}

function modeOf(dryRun: boolean): 'run' | 'dry-run' {
  return dryRun ? 'dry-run' : 'run';
}

function createMigrateCommand(): Command {
  return defineCommand({
    name: 'db:migrate',
    description: 'Применить ожидающие SQL-миграции (database в angarika.config.ts)',
    requiresConfig: true,
    run: async (context) =>
      runWithRunner('migrate', context, async ({ settings, runner }) => {
        const dryRun = context.options['dry-run'] === true;
        const result = await runner.migrate({ dryRun });
        const planned = dryRun ? result.pending.length : result.applied.length;

        if (context.io.json) {
          context.io.outJson({
            command: 'db:migrate',
            driver: settings.driver,
            filename: displayFilename(settings, context.cwd),
            mode: modeOf(dryRun),
            ok: true,
            applied: result.applied,
            skipped: result.skipped,
            pending: result.pending,
          });
          return ExitCode.Ok;
        }

        if (result.skipped.length === 0 && planned === 0) {
          context.io.out('db:migrate: миграций нет, применять нечего');
          return ExitCode.Ok;
        }

        for (const migration of result.applied) {
          context.io.out(
            `applied ${migration.id}` +
              (migration.executionMs === null ? '' : ` (${String(migration.executionMs)} ms)`),
          );
        }

        if (dryRun) {
          for (const id of result.pending) context.io.out(`would apply ${id}`);
        }

        context.io.out(
          dryRun
            ? `db:migrate: --dry-run, будет применено ${String(planned)}, ` +
                `пропущено ${String(result.skipped.length)}`
            : `db:migrate: применено ${String(result.applied.length)}, ` +
                `пропущено ${String(result.skipped.length)}, ` +
                `ожидает ${String(result.pending.length)}`,
        );

        return ExitCode.Ok;
      }),
  });
}

function createStatusCommand(): Command {
  return defineCommand({
    name: 'db:status',
    description: 'Показать применённые и ожидающие миграции',
    requiresConfig: true,
    run: async (context) =>
      runWithRunner('status', context, async ({ settings, runner }) => {
        const status = await runner.status();

        if (context.io.json) {
          context.io.outJson({
            command: 'db:status',
            driver: settings.driver,
            filename: displayFilename(settings, context.cwd),
            counts: {
              applied: status.appliedCount,
              pending: status.pendingCount,
              total: status.migrations.length,
            },
            lastAppliedId: status.lastAppliedId,
            migrations: status.migrations,
          });
          return ExitCode.Ok;
        }

        if (status.migrations.length === 0) {
          context.io.out(
            `db:status: миграций нет (${displayDirs(settings.migrationsDirs, context.cwd)})`,
          );
          return ExitCode.Ok;
        }

        const rows = status.migrations.map((migration) => [
          migration.id,
          migration.status,
          migration.checksum.slice(0, 12),
          migration.appliedAt ?? '-',
          migration.executionMs === null ? '-' : `${String(migration.executionMs)} ms`,
        ]);

        context.io.out(renderTable(['ID', 'STATUS', 'CHECKSUM', 'APPLIED AT', 'EXEC'], rows));
        context.io.out(
          `db:status: applied ${String(status.appliedCount)}, pending ` +
            `${String(status.pendingCount)} (${settings.driver}: ` +
            `${displayFilename(settings, context.cwd)})`,
        );

        return ExitCode.Ok;
      }),
  });
}

function createRollbackCommand(): Command {
  return defineCommand({
    name: 'db:rollback',
    description: 'Откатить последние миграции (по умолчанию одну)',
    requiresConfig: true,
    options: [
      {
        name: 'steps',
        flags: ['--steps'],
        type: 'string',
        description: 'Сколько миграций откатить; по умолчанию 1',
      },
    ],
    run: async (context) => {
      const steps = parseSteps(context.options.steps);

      return runWithRunner('rollback', context, async ({ settings, runner }) => {
        const dryRun = context.options['dry-run'] === true;
        const result = await runner.rollback({ steps, dryRun });

        if (context.io.json) {
          context.io.outJson({
            command: 'db:rollback',
            driver: settings.driver,
            filename: displayFilename(settings, context.cwd),
            mode: modeOf(dryRun),
            ok: true,
            steps,
            rolledBack: result.rolledBack,
            remaining: result.remaining,
          });
          return ExitCode.Ok;
        }

        if (result.rolledBack.length === 0) {
          context.io.out(
            dryRun
              ? 'db:rollback: --dry-run, применённых миграций нет'
              : 'db:rollback: применённых миграций нет, откатывать нечего',
          );
          return ExitCode.Ok;
        }

        for (const migration of result.rolledBack) {
          context.io.out(
            dryRun
              ? `would roll back ${migration.id}`
              : `rolled back ${migration.id}` +
                  (migration.executionMs === null
                    ? ''
                    : ` (${String(migration.executionMs)} ms)`),
          );
        }

        context.io.out(
          dryRun
            ? `db:rollback: --dry-run, будет откачено ${String(result.rolledBack.length)}, ` +
                `останется ${String(result.remaining.length)}`
            : `db:rollback: откачено ${String(result.rolledBack.length)}, ` +
                `осталось ${String(result.remaining.length)}`,
        );

        return ExitCode.Ok;
      });
    },
  });
}

function createSeedCommand(): Command {
  return defineCommand({
    name: 'db:seed',
    description: 'Выполнить seeds/*.sql из database.seeds',
    requiresConfig: true,
    run: async (context) =>
      runWithRunner('seed', context, async ({ settings, runner }) => {
        const dryRun = context.options['dry-run'] === true;
        const result = await runner.seed({ dryRun });

        if (context.io.json) {
          context.io.outJson({
            command: 'db:seed',
            driver: settings.driver,
            filename: displayFilename(settings, context.cwd),
            mode: modeOf(dryRun),
            ok: true,
            seeds: result.seeds,
            executed: result.executed,
          });
          return ExitCode.Ok;
        }

        if (result.seeds.length === 0) {
          context.io.out(`db:seed: сидов нет (${displayDirs(settings.seedsDirs, context.cwd)})`);
          return ExitCode.Ok;
        }

        for (const name of result.seeds) {
          context.io.out(dryRun ? `would seed ${name}` : `seeded ${name}`);
        }

        context.io.out(
          dryRun
            ? `db:seed: --dry-run, будет выполнено ${String(result.seeds.length)} сидов`
            : `db:seed: выполнено ${String(result.executed)} сидов`,
        );

        return ExitCode.Ok;
      }),
  });
}

/** Четыре команды `db:*`: help собирает список из реестра. */
export function createDbCommands(): readonly Command[] {
  return [createMigrateCommand(), createStatusCommand(), createRollbackCommand(), createSeedCommand()];
}
