/**
 * Контракты миграций: модель файла, порт хранилища и отчёты раннера.
 *
 * Пакет намеренно не зависит ни от одного рантайм-пакета: модели, порты и
 * раннер работают с чистыми строками SQL, а адаптер БД приходит снаружи.
 */

/** Одна миграция: up обязателен, down нужен только для отката. */
export interface Migration {
  /** Стабильный идентификатор: имя файла без суффикса `.up.sql`. */
  readonly id: string;
  /** SQL применения. Выполняется одной транзакцией. */
  readonly up: string;
  /** SQL отката; отсутствие — ошибка только при rollback. */
  readonly down?: string;
  /**
   * SHA-256 содержимого `up` (см. `checksumOf`). Если не передан, раннер
   * считает его сам. Хранится в `Migration` для того, чтобы проверять
   * целостность уже применённых миграций.
   */
  readonly checksum?: string;
  /** Исходный файл — только для сообщений об ошибках. */
  readonly sourcePath?: string;
}

/** Сид: SQL-скрипт, применяемый по требованию (не отслеживается в таблице). */
export interface Seed {
  /** Имя файла без `.sql`. */
  readonly name: string;
  readonly sql: string;
  /** SHA-256 содержимого; заполняется загрузчиком. */
  readonly checksum?: string;
  readonly sourcePath?: string;
}

/** Статус миграции в отчёте: применена или ждёт применения. */
export type MigrationStatusValue = 'applied' | 'pending';

/** Запись таблицы `_angarika_migrations`: что и когда применили. */
export interface MigrationRecord {
  readonly id: string;
  readonly checksum: string;
  /** ISO 8601 (UTC): момент коммита транзакции миграции. */
  readonly appliedAt: string;
  readonly executionMs: number;
}

/** Строка отчёта `runner.status()`. */
export interface MigrationState {
  readonly id: string;
  readonly status: MigrationStatusValue;
  readonly checksum: string;
  readonly appliedAt: string | null;
  readonly executionMs: number | null;
}

/** Отчёт о состоянии: применяемые/ожидающие и счётчики. */
export interface MigrationStatus {
  readonly migrations: readonly MigrationState[];
  readonly applied: readonly MigrationState[];
  readonly pending: readonly MigrationState[];
  readonly appliedCount: number;
  readonly pendingCount: number;
  /** Последняя применённая миграция (хвост строгого порядка). */
  readonly lastAppliedId: string | null;
}

/** Один шаг миграции в отчёте migrate/rollback. */
export interface MigrationStep {
  readonly id: string;
  readonly checksum: string;
  /** null в dry-run: SQL не исполнялся. */
  readonly executionMs: number | null;
}

export interface MigrateOptions {
  /** Только план: ничего не пишет в БД, но валидирует историю и checksum. */
  readonly dryRun?: boolean;
}

export interface MigrateResult {
  readonly dryRun: boolean;
  /** Применено сейчас; в dry-run — пусто. */
  readonly applied: readonly MigrationStep[];
  /** Уже были применены до запуска. */
  readonly skipped: readonly string[];
  /** Осталось применить после запуска; в dry-run — план. */
  readonly pending: readonly string[];
}

export interface RollbackOptions {
  /** Сколько шагов откатить; по умолчанию 1. Больше применённых — откат всех. */
  readonly steps?: number;
  readonly dryRun?: boolean;
}

export interface RollbackResult {
  readonly dryRun: boolean;
  /** Откачено сейчас; в dry-run — план. */
  readonly rolledBack: readonly MigrationStep[];
  /** Что осталось применённым после отката; в dry-run — прогноз. */
  readonly remaining: readonly string[];
}

export interface SeedOptions {
  readonly dryRun?: boolean;
}

export interface SeedResult {
  readonly dryRun: boolean;
  /** Имена сидов: выполненных или запланированных в dry-run. */
  readonly seeds: readonly string[];
  /** Сколько SQL реально исполнено (в dry-run — 0). */
  readonly executed: number;
}

/** Порт хранилища состояния и транзакций. Реализуется адаптером БД. */
export interface MigrationStore {
  /** Создаёт таблицу миграций, если её ещё нет. Идемпотентно. */
  setup(): Promise<void>;
  /** Применённые миграции в порядке применения (старые → новые). */
  applied(): Promise<readonly MigrationRecord[]>;
  /**
   * Выполняет работу в одной транзакции: либо коммит всего, либо откат всего.
   * Вложенные транзакции не поддерживаются.
   */
  transaction<T>(work: (driver: MigrationDriver) => Promise<T>): Promise<T>;
}

/**
 * Драйвер внутри транзакции: исполняет SQL миграции и ведёт её запись.
 * `record` и `remove` обязаны попадать в ту же транзакцию, что и `exec`,
 * иначе падение SQL оставит «применённую» миграцию без изменений.
 */
export interface MigrationDriver {
  /** Выполняет один или несколько SQL-стейтментов (без собственной транзакции). */
  exec(sql: string): Promise<void>;
  /** Записывает факт применения текущей миграции. */
  record(record: MigrationRecord): Promise<void>;
  /** Удаляет запись при откате. */
  remove(id: string): Promise<void>;
  /**
   * Перечитывает факт применения внутри текущей транзакции. Нужен Postgres:
   * advisory lock берётся после чтения общего state, поэтому второй инстанс
   * обязан проверить запись уже под локом и пропустить миграцию.
   */
  isApplied?(id: string): Promise<boolean>;
}

/** Настройки `MigrationRunner`. */
export interface MigrationRunnerOptions {
  readonly store: MigrationStore;
  readonly migrations: readonly Migration[];
  readonly seeds?: readonly Seed[];
  /** Источник времени: тесты и детерминированный вывод. */
  readonly now?: () => Date;
}
