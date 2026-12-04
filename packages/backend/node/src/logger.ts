import {
  isLogLevel,
  logLevelWeight,
  type LogFields,
  type LoggerPort,
  type LogLevel,
} from '@angarika/backend-core';

export interface StderrLoggerOptions {
  /** Порог: ниже — не пишется. По умолчанию ANGARIKA_LOG_LEVEL или 'info'. */
  level?: LogLevel;
  /** Для тестов: подменить окружение. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Реализация логгера в backend-node: одна строка JSON на запись в stderr.
 *
 * Фильтрация уровней — здесь, а не в порте: «не настроил — работает»
 * (дефолт info), ядро остаётся чистым.
 */
export function stderrLogger(options: StderrLoggerOptions = {}): LoggerPort {
  const env = options.env ?? process.env;
  const envLevel = env.ANGARIKA_LOG_LEVEL;
  const level = options.level ?? (isLogLevel(envLevel) ? envLevel : 'info');
  const minimum = logLevelWeight(level);

  function write(entryLevel: LogLevel, message: string, fields?: LogFields): void {
    if (logLevelWeight(entryLevel) < minimum) return;

    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level: entryLevel,
      msg: message,
      ...fields,
    });

    process.stderr.write(`${line}\n`);
  }

  return {
    debug(message: string, fields?: LogFields): void {
      write('debug', message, fields);
    },
    info(message: string, fields?: LogFields): void {
      write('info', message, fields);
    },
    warn(message: string, fields?: LogFields): void {
      write('warn', message, fields);
    },
    error(message: string, fields?: LogFields): void {
      write('error', message, fields);
    },
  };
}
