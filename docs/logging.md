# Логирование: LoggerPort

## Порт (ядро)

```ts
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export interface LogFields {
  readonly [key: string]: string | number | boolean | null;
}
export interface LoggerPort {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
}
```

- **Структура, не строки**: порт принимает `msg` + поля; формат решает реализация.
- **Никакой конфигурации уровней в порте**: фильтрацию делает реализация.
- **Дефолт — `nullLogger`**: чистый `@angarika/core` ничего не пишет.

## Реализация (`@angarika/node`)

```ts
import { createApp } from '@angarika/core';
import { serve, stderrLogger } from '@angarika/node';

const app = createApp();
serve(app, { port: 3000 }); // serve() включает stdoutLogger()

// Явный логгер приложения имеет приоритет:
const explicit = createApp({ logger: stderrLogger({ level: 'info' }) });
serve(explicit, { port: 3001 });

// Отключить логи транспорта:
serve(app, { port: 3000, logger: false });
```

- `serve()` использует `stdoutLogger()` по умолчанию, если у приложения не
  задан явный `logger`; `logger: false` полностью отключает логи
  (`nullLogger`), `logger: <port>` переопределяет приложение;
- логгер общий для приложения и всех его `serve()`-серверов; явный
  `createApp({ logger })` (включая `nullLogger`) имеет приоритет над
  авто-`stdoutLogger`;
- `stderrLogger()` остаётся для journald/stderr-потока;
- одна строка JSON на запись, ноль зависимостей;
- порог: `level` опции → `ANGARIKA_LOG_LEVEL` → `info`;
- `ts` — ISO-строка: читается в `journalctl`/`docker logs`; цена — доли
  микросекунды, если станет заметно — профиль, а не спор.

## Что логируется

**Одна запись на запрос**, уровень из статуса: `≥500 → error`, `≥400 → warn`,
иначе `info`. Поля: `method`, `path`, `status`, `durationMs`, `requestId`,
`channel`.

- `channel` — `http` по умолчанию; MCP передаёт `mcp` (`app.handle(request, { channel })`),
  WS-события идут с `ws`-контекстом;
- непойманное исключение → `error` + `error`/`stack`, ответ 500 по контракту;
  для штатных 4xx (`HttpError`) пишется `error`-сообщение без `stack` —
  стек только у 5xx, иначе каждый 404 шумит указателем на `new App`;
- WS: `ws.upgrade` (info), `ws.upgrade.rejected` (warn, со статусом),
  `ws.close` (debug), `ws.backpressure` (debug).

## Приватность — механика, не обещание

Поля записи формируются из явного списка: объектов с заголовками или телом
в лог-точках просто нет. Тест-гейт прогоняет запрос с `Authorization`,
токеном и телом и проверяет, что ни одна запись не содержит ни токена, ни
тела, ни ключей `headers`/`authorization`. Секрет auth в лог не попадает
по той же причине.

## Не делаем (скоуп-гейт)

DSL уровней, ротация файлов, отправка во внешние сервисы, распределённый
трейсинг до второй ноды. Всё это — реализации поверх порта, когда придёт
потребность.
