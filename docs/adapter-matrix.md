# Adapter capability matrix

Матрица «адаптер → гарантии → когда выбирать». Профили подтверждаются типами
и контрактными сьютами из `@angarika/testing`; запись в таблице без сьюта
не считается подтверждённой гарантией.

| Возможность | Реализация                       | Профиль / гарантии                                                                                                       | Контрактный сьют                                                                                   | Когда выбирать                                                                                       |
| ----------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Queue       | `@angarika/db` memory            | базовый `QueuePort`; at-most-once, FIFO, без durable-доставки                                                            | `describeQueuePortContract`                                                                        | тесты, примеры, короткоживущие задачи                                                                |
| Queue       | `@angarika/sqlite`               | `AtLeastOnceQueuePort` + `DeadLetterQueuePort`: visibility, attempts, retry/backoff, DLQ, `stats`/`dlqList`/`dlqRequeue` | `describeQueuePortContract`, `describeAtLeastOnceQueueContract`, `describeDeadLetterQueueContract` | несколько процессов/рестарты, нужна durable-доставка; идемпотентность эффекта остаётся у потребителя |
| Storage     | `@angarika/db` memory            | KV + TTL, без персистентности                                                                                            | `describeStorageContract`                                                                          | кэш/сессии/тесты                                                                                     |
| Storage     | `@angarika/sqlite`               | KV + TTL в SQLite, персистентность между рестартами                                                                      | `describeStorageContract`                                                                          | локальный single-node production                                                                     |
| Rate limit  | `@angarika/core` MemoryRateLimit | fixed window; до 2× лимита на стыке окон                                                                                 | `describeRateLimitContract`                                                                        | один процесс / тесты                                                                                 |
| Mail        | `@angarika/mail` SMTP            | single relay, без MX/очереди; отправка через submission                                                                  | unit/transport tests                                                                               | почта через собственный Postfix/SMTP                                                                 |
| Migrations  | `@angarika/sqlite`               | checksum, строгий порядок, rollback, транзакция на миграцию                                                              | migration tests                                                                                    | SQLite-приложения                                                                                    |
| Transport   | `@angarika/node`                 | Fetch-совместимый HTTP, статика с ETag/Range, graceful shutdown, health                                                  | node transport и static tests                                                                      | Node single-node                                                                                     |
| Transport   | `@angarika/websocket`            | WebSocket поверх `ws`; WS route compatibility                                                                            | transport tests                                                                                    | realtime-комнаты/hub                                                                                 |

## Платформа

- `@angarika/db` требует **Node.js >= 24**: корень использует
  `node:fs`/`node:crypto`/`node:path` (discovery и checksum миграций), это не
  edge/browser-пакет. Его автономность — отсутствие зависимости от
  `@angarika/core`, а не переносимость за пределы Node.
- `@angarika/sqlite` требует **Node.js >= 24** и встроенного `node:sqlite`.
  Статус `node:sqlite` проверяется по документации той версии Node, на
  которой работает приложение.
- `@angarika/node`, `@angarika/websocket`, `@angarika/mail` и
  `@angarika/client` также Node-пакеты; `@angarika/core`, `@angarika/react`,
  `@angarika/vue` и `@angarika/pwa` не импортируют `node:*`.

## Правила замены

Граница доказанности: сьюты из `@angarika/testing` есть для storage,
rate-limit и queue (базовый профиль, at-least-once, DLQ).
Для mail, migrations, node-транспорта и WebSocket второго адаптера и общего
сьюта пока нет — это остаток критерия 6 `framework-finish.md`, а не
заявленная гарантия.

- Адаптер зависит от своего контракта и фундамента, но не от другого адаптера.
- `QueuePort` не обещает exactly-once: at-least-once допускает повтор;
  идемпотентный эффект живёт в доменном хранилище потребителя.
- Порт добавляется, когда есть второй адаптер или внешний потребитель с
  отличающимся контрактом; спекулятивный порт не вводится.
- `StoragePort` — KV для кэша/сессий, не транзакционная БД для доменных
  счетов; для таких данных вводится собственный доменный порт.
- Смена адаптера не меняет ожидаемого поведения или сразу сообщает, каких
  гарантий не хватает (тип профиля + контрактный сьют + эта колонка).

См. [составную архитектуру](design/composable-architecture.md).
