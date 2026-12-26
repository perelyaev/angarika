import {
  isLogLevel,
  logLevelWeight,
  type LogFields,
  type LoggerPort,
  type LogLevel,
} from '@angarika/core';

export interface JsonLoggerOptions {
  /** Порог: ниже — не пишется. По умолчанию ANGARIKA_LOG_LEVEL или 'info'. */
  level?: LogLevel;
  /** Для тестов: подменить окружение. */
  env?: NodeJS.ProcessEnv;
}

export type StderrLoggerOptions = JsonLoggerOptions;
export type StdoutLoggerOptions = JsonLoggerOptions;

function createJsonLogger(
  writeLine: (line: string) => void,
  options: JsonLoggerOptions,
): LoggerPort {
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

    writeLine(`${line}\n`);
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

/**
 * Одна строка JSON на запись в stdout. `serve()` использует этот логгер по
 * умолчанию; уровень — `ANGARIKA_LOG_LEVEL` или `info`.
 */
export function stdoutLogger(options: StdoutLoggerOptions = {}): LoggerPort {
  return createJsonLogger((line) => process.stdout.write(line), options);
}

/**
 * Реализация логгера в @angarika/node: одна строка JSON на запись в stderr.
 *
 * Фильтрация уровней — здесь, а не в порте: «не настроил — работает»
 * (дефолт info), ядро остаётся чистым.
 */
export function stderrLogger(options: StderrLoggerOptions = {}): LoggerPort {
  return createJsonLogger((line) => process.stderr.write(line), options);
}
