/**
 * Коды выхода CLI. Контракт стабилен: скрипты и CI рассчитывают на них.
 *
 * 0 — успех; 1 — ошибка выполнения (битый app/конфиг, запись файла,
 * расхождение --check); 2 — ошибка использования (флаги, аргументы,
 * неизвестная команда); 3 — не найден конфиг или зависимость проекта
 * (пакет-генератор, конвертер схем, сломанный конвертер); 130 — SIGINT.
 */
export const ExitCode = {
  Ok: 0,
  Error: 1,
  Usage: 2,
  NoConfig: 3,
  Interrupted: 130,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

/** Ошибка CLI с кодом выхода. Всё, что не CliError, считается ошибкой 1. */
export class CliError extends Error {
  readonly code: number;

  constructor(message: string, code: number = ExitCode.Error) {
    super(message);
    this.name = 'CliError';
    this.code = code;
  }
}

/** Неверные флаги/аргументы: exit 2, пользователь может исправить вызов. */
export class UsageError extends CliError {
  constructor(message: string) {
    super(message, ExitCode.Usage);
    this.name = 'UsageError';
  }
}

/** Конфиг не найден ни одним из способов discovery: exit 3. */
export class ConfigNotFoundError extends CliError {
  constructor(message: string) {
    super(message, ExitCode.NoConfig);
    this.name = 'ConfigNotFoundError';
  }
}

/** Прерванный по сигналу процесс (в том числе дочерний) — 130. */
export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
