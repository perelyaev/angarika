/** Порт логирования: структура, а не строки; уровни фильтрует реализация. */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Только примитивы: тела, заголовки и токены в лог не попадают по построению. */
export type LogFields = Readonly<Record<string, string | number | boolean | null>>;

export interface LoggerPort {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function isLogLevel(value: unknown): value is LogLevel {
  return value === 'debug' || value === 'info' || value === 'warn' || value === 'error';
}

/** Сравнение уровней для реализаций: ядро фильтрацию не делает. */
export function logLevelWeight(level: LogLevel): number {
  return LEVELS[level];
}

/** Дефолт ядра: чистый @angarika/core ничего не пишет. */
export const nullLogger: LoggerPort = Object.freeze({
  debug(): void {
    // NullLogger молчит по определению.
  },
  info(): void {
    // NullLogger молчит по определению.
  },
  warn(): void {
    // NullLogger молчит по определению.
  },
  error(): void {
    // NullLogger молчит по определению.
  },
});
