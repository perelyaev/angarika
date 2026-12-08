/**
 * Ошибки миграций. Все наследуют `MigrationError` и несут машинный `code`,
 * чтобы CLI и приложения могли отличать классы сбоев без разбора текста.
 */
export class MigrationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

/** Две миграции (или два сида) с одинаковым идентификатором. */
export class DuplicateMigrationError extends MigrationError {
  readonly id: string;

  constructor(id: string, what = 'миграции') {
    super(
      'duplicate_migration',
      `${what} с идентификатором "${id}" объявлены дважды: ` +
        'порядок применения неоднозначен. Оставьте один файл на миграцию.',
    );
    this.id = id;
  }
}

/** Содержимое применённой миграции изменилось после применения. */
export class ChecksumMismatchError extends MigrationError {
  readonly id: string;
  readonly expected: string;
  readonly actual: string;

  constructor(id: string, expected: string, actual: string) {
    super(
      'checksum_mismatch',
      `миграция ${id} изменилась после применения: checksum в БД ${expected}, ` +
        `в файле ${actual}. Применённые миграции неизменяемы — создайте новую ` +
        'миграцию с исправлением.',
    );
    this.id = id;
    this.expected = expected;
    this.actual = actual;
  }
}

/** Rollback требует down, но его нет. */
export class MissingDownMigrationError extends MigrationError {
  readonly id: string;

  constructor(id: string) {
    super(
      'missing_down',
      `у миграции ${id} нет down-файла: откатить её нечем. ` +
        `Добавьте ${id}.down.sql или откатывайте более поздние миграции.`,
    );
    this.id = id;
  }
}

/** История в БД не совпадает со строгим порядком файлов. */
export class MigrationOrderError extends MigrationError {
  constructor(message: string) {
    super('migration_order', message);
  }
}

/** Невалидное имя файла миграции/сида или недопустимый путь. */
export class MigrationNameError extends MigrationError {
  readonly fileName: string;

  constructor(fileName: string, reason: string) {
    super(
      'migration_name',
      `недопустимое имя файла миграции/сида "${fileName}": ${reason}. ` +
        'Разрешены буквы, цифры, ".", "_", "-"; имя не может начинаться с точки ' +
        'и не может содержать ".." или разделители пути.',
    );
    this.fileName = fileName;
  }
}

/** Структурная проблема каталога: нет каталога, down без up, битый симлинк. */
export class MigrationFileError extends MigrationError {
  constructor(message: string) {
    super('migration_file', message);
  }
}

/** SQL миграции упал; транзакция откатана. */
export class MigrationExecutionError extends MigrationError {
  readonly id: string;

  constructor(id: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      'migration_execution',
      `миграция ${id} не применилась, транзакция откатана: ${detail}`,
    );
    this.id = id;
  }
}

/** SQL сида упал; транзакция откатана. */
export class SeedExecutionError extends MigrationError {
  readonly name: string;

  constructor(name: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super('seed_execution', `сид ${name} не выполнился, транзакция откатана: ${detail}`);
    this.name = name;
  }
}
