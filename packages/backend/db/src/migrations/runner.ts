import { checksumOf } from './checksum.js';
import {
  ChecksumMismatchError,
  DuplicateMigrationError,
  MigrationError,
  MigrationExecutionError,
  MigrationOrderError,
  MissingDownMigrationError,
  SeedExecutionError,
} from './errors.js';
import type {
  MigrateOptions,
  MigrateResult,
  Migration,
  MigrationRecord,
  MigrationRunnerOptions,
  MigrationState,
  MigrationStatus,
  MigrationStep,
  RollbackOptions,
  RollbackResult,
  Seed,
  SeedOptions,
  SeedResult,
} from './types.js';

interface LoadedState {
  /** Определения в строгом порядке идентификаторов. */
  readonly definitions: readonly Migration[];
  /** Применённые записи в порядке применения. */
  readonly records: readonly MigrationRecord[];
  readonly appliedIds: readonly string[];
  readonly pending: readonly Migration[];
}

function checksumOfMigration(migration: Migration): string {
  return migration.checksum ?? checksumOf(migration.up);
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assertSteps(steps: number): void {
  if (!Number.isSafeInteger(steps) || steps <= 0) {
    throw new RangeError('MigrationRunner.rollback: steps должен быть положительным целым');
  }
}

/**
 * Раннер миграций: строгий порядок, checksum, транзакция на миграцию.
 *
 * Раннер ничего не знает про SQL-диалект и файловую систему: определения
 * приходят из `discoverMigrations` (или из кода), исполнение — через
 * `MigrationStore`. Поэтому один и тот же раннер работает с SQLite, тестовым
 * in-memory стором и будущими драйверами.
 */
export class MigrationRunner {
  readonly #store: MigrationRunnerOptions['store'];
  readonly #definitions: readonly Migration[];
  readonly #seeds: readonly Seed[];
  readonly #now: () => Date;

  constructor(options: MigrationRunnerOptions) {
    this.#store = options.store;
    this.#definitions = [...options.migrations].sort((left, right) =>
      compareIds(left.id, right.id),
    );
    this.#seeds = [...(options.seeds ?? [])].sort((left, right) =>
      compareIds(left.name, right.name),
    );
    this.#now = options.now ?? ((): Date => new Date());

    this.#assertDefinitionsUnique();
  }

  /** Определения миграций в строгом порядке. */
  get migrations(): readonly Migration[] {
    return this.#definitions;
  }

  get seeds(): readonly Seed[] {
    return this.#seeds;
  }

  #assertDefinitionsUnique(): void {
    const seen = new Set<string>();

    for (const migration of this.#definitions) {
      if (seen.has(migration.id)) throw new DuplicateMigrationError(migration.id);
      seen.add(migration.id);
    }
  }

  /**
   * Читает историю и сверяет её со строгими правилами:
   * применённые — префикс отсортированных файлов, checksum не разошёлся,
   * дубликатов нет. Любое расхождение — ошибка, а не «пропустим молча».
   */
  async #loadState(): Promise<LoadedState> {
    const records = [...(await this.#store.applied())];
    const byId = new Map(this.#definitions.map((migration) => [migration.id, migration]));
    const seen = new Set<string>();

    for (const record of records) {
      if (seen.has(record.id)) {
        throw new DuplicateMigrationError(record.id, 'записи в _angarika_migrations');
      }
      seen.add(record.id);

      if (!byId.has(record.id)) {
        throw new MigrationOrderError(
          `в БД отмечена миграция ${record.id}, которой нет среди файлов. ` +
            'Восстановите файл миграции: удалять применённую миграцию нельзя.',
        );
      }
    }

    const appliedIds = records.map((record) => record.id);
    const expected = this.#definitions.slice(0, appliedIds.length).map(({ id }) => id);

    for (let index = 0; index < appliedIds.length; index += 1) {
      if (appliedIds[index] !== expected[index]) {
        throw new MigrationOrderError(
          `история миграций не совпадает со строгим порядком файлов: ` +
            `в БД применено [${appliedIds.join(', ')}], ожидался префикс ` +
            `[${expected.join(', ')}]. Не применяйте миграции в обход ` +
            'ANGARIKA-раннера: добавьте недостающие файлы или новую миграцию.',
        );
      }
    }

    for (const record of records) {
      const migration = byId.get(record.id);
      if (migration === undefined) continue;

      const checksum = checksumOfMigration(migration);
      if (checksum !== record.checksum) {
        throw new ChecksumMismatchError(record.id, record.checksum, checksum);
      }
    }

    return {
      definitions: this.#definitions,
      records,
      appliedIds,
      pending: this.#definitions.slice(appliedIds.length),
    };
  }

  /** Состояние: applied/pending по каждому файлу, в строгом порядке. */
  async status(): Promise<MigrationStatus> {
    const state = await this.#loadState();
    const byId = new Map(state.records.map((record) => [record.id, record]));
    const rows: MigrationState[] = state.definitions.map((migration) => {
      const record = byId.get(migration.id);
      const checksum = checksumOfMigration(migration);

      return record === undefined
        ? {
            id: migration.id,
            status: 'pending',
            checksum,
            appliedAt: null,
            executionMs: null,
          }
        : {
            id: migration.id,
            status: 'applied',
            checksum,
            appliedAt: record.appliedAt,
            executionMs: record.executionMs,
          };
    });

    const applied = rows.filter((row) => row.status === 'applied');
    const pending = rows.filter((row) => row.status === 'pending');
    const last = applied.at(-1);

    return {
      migrations: rows,
      applied,
      pending,
      appliedCount: applied.length,
      pendingCount: pending.length,
      lastAppliedId: last?.id ?? null,
    };
  }

  /**
   * Применяет все ожидающие миграции по одной транзакции на миграцию.
   * Повторный запуск идемпотентен: уже применённое пропускается.
   */
  async migrate(options: MigrateOptions = {}): Promise<MigrateResult> {
    const dryRun = options.dryRun === true;
    const state = await this.#loadState();
    const skipped = [...state.appliedIds];
    const pending = state.pending.map(({ id }) => id);

    if (dryRun) {
      return { dryRun: true, applied: [], skipped, pending };
    }

    if (state.pending.length === 0) {
      return { dryRun: false, applied: [], skipped, pending: [] };
    }

    await this.#store.setup();

    const applied: MigrationStep[] = [];

    for (const migration of state.pending) {
      const checksum = checksumOfMigration(migration);
      const started = Date.now();

      try {
        const appliedNow = await this.#store.transaction(async (driver) => {
          // Другой инстанс мог применить миграцию, пока мы ждали его
          // advisory lock: перечитываем журнал уже внутри транзакции.
          if (driver.isApplied !== undefined && (await driver.isApplied(migration.id))) {
            return false;
          }
          await driver.exec(migration.up);
          await driver.record({
            id: migration.id,
            checksum,
            appliedAt: this.#now().toISOString(),
            executionMs: Date.now() - started,
          });
          return true;
        });
        if (!appliedNow) {
          skipped.push(migration.id);
          continue;
        }
      } catch (error) {
        if (error instanceof MigrationError) throw error;
        throw new MigrationExecutionError(migration.id, error);
      }

      applied.push({ id: migration.id, checksum, executionMs: Date.now() - started });
    }

    return { dryRun: false, applied, skipped, pending: [] };
  }

  /**
   * Откатывает последние `steps` применённых миграций в обратном порядке.
   * План проверяется целиком до первого SQL: миграция без down не даст
   * откатить половину серии.
   */
  async rollback(options: RollbackOptions = {}): Promise<RollbackResult> {
    const steps = options.steps ?? 1;
    assertSteps(steps);

    const dryRun = options.dryRun === true;
    const state = await this.#loadState();
    const byId = new Map(this.#definitions.map((migration) => [migration.id, migration]));
    const tail = state.records.slice(Math.max(0, state.records.length - steps)).reverse();

    const plan = tail.map((record) => {
      const migration = byId.get(record.id);
      if (migration === undefined) {
        throw new MigrationOrderError(`в БД отмечена миграция ${record.id}, которой нет в файлах`);
      }
      if (migration.down === undefined || migration.down.trim() === '') {
        throw new MissingDownMigrationError(migration.id);
      }

      return { record, migration };
    });

    const remaining = state.records
      .slice(0, state.records.length - plan.length)
      .map(({ id }) => id);

    if (dryRun) {
      return {
        dryRun: true,
        rolledBack: plan.map(({ migration, record }) => ({
          id: migration.id,
          checksum: record.checksum,
          executionMs: null,
        })),
        remaining,
      };
    }

    if (plan.length === 0) return { dryRun: false, rolledBack: [], remaining };

    const rolledBack: MigrationStep[] = [];

    for (const { migration, record } of plan) {
      const down = migration.down;
      if (down === undefined) throw new MissingDownMigrationError(migration.id);

      const started = Date.now();

      try {
        await this.#store.transaction(async (driver) => {
          await driver.exec(down);
          await driver.remove(migration.id);
        });
      } catch (error) {
        if (error instanceof MigrationError) throw error;
        throw new MigrationExecutionError(migration.id, error);
      }

      rolledBack.push({
        id: migration.id,
        checksum: record.checksum,
        executionMs: Date.now() - started,
      });
    }

    return { dryRun: false, rolledBack, remaining };
  }

  /**
   * Выполняет сиды по порядку, каждый в своей транзакции. Сиды не
   * отслеживаются в таблице миграций: идемпотентность — их собственная
   * ответственность (`INSERT OR IGNORE` и т.п.).
   */
  async seed(options: SeedOptions = {}): Promise<SeedResult> {
    const dryRun = options.dryRun === true;
    const names = this.#seeds.map(({ name }) => name);

    if (dryRun) return { dryRun: true, seeds: names, executed: 0 };

    if (this.#seeds.length === 0) return { dryRun: false, seeds: [], executed: 0 };

    const seen = new Set<string>();
    for (const seed of this.#seeds) {
      if (seen.has(seed.name)) throw new DuplicateMigrationError(seed.name, 'сиды');
      seen.add(seed.name);
    }

    await this.#store.setup();

    for (const seed of this.#seeds) {
      try {
        await this.#store.transaction(async (driver) => {
          await driver.exec(seed.sql);
        });
      } catch (error) {
        if (error instanceof MigrationError) throw error;
        throw new SeedExecutionError(seed.name, error);
      }
    }

    return { dryRun: false, seeds: names, executed: this.#seeds.length };
  }
}
