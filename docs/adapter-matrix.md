# Adapter capability matrix

Матрица «адаптер → гарантии → когда выбирать». Профили подтверждаются типами
и контрактными сьютами из `@angarika/testing`; запись в таблице без сьюта
не считается подтверждённой гарантией.

| Возможность   | Реализация                    | Профиль / гарантии                                                                                                       | Контрактный сьют                                                                                    | Когда выбирать                                                                                       |
| ------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Queue         | `@angarika/queue` memory      | базовый `QueuePort`; at-most-once, FIFO, без durable-доставки                                                            | `describeQueuePortContract`                                                                         | тесты, примеры, короткоживущие задачи                                                                |
| Queue         | `@angarika/queue-sqlite`      | `AtLeastOnceQueuePort` + `DeadLetterQueuePort`: visibility, attempts, retry/backoff, DLQ, `stats`/`dlqList`/`dlqRequeue` | `describeQueuePortContract`, `describeAtLeastOnceQueueContract`, `describeDeadLetterQueueContract`  | несколько процессов/рестарты, нужна durable-доставка; идемпотентность эффекта остаётся у потребителя |
| Storage       | `@angarika/storage` memory    | KV + TTL, без персистентности                                                                                            | `describeStorageContract`                                                                           | кэш/сессии/тесты                                                                                     |
| Storage       | `@angarika/storage-sqlite`    | KV + TTL в SQLite, персистентность между рестартами                                                                      | `describeStorageContract`                                                                           | локальный single-node production                                                                     |
| Rate limit    | `@angarika/rate-limit` memory | fixed window; до 2× лимита на стыке окон                                                                                 | `describeRateLimitContract`                                                                         | один процесс / тесты                                                                                 |
| Mail          | `@angarika/mail` SMTP         | single relay, без MX/очереди; отправка через submission                                                                  | unit/transport tests                                                                                | почта через собственный Postfix/SMTP                                                                 |
| Payments      | `@angarika/payments` memory   | контракт `PaymentProvider`; HMAC-вебхуки; без durable-гарантий                                                           | provider tests; `describePaymentEventConsumerContract` — на фейке consumer, не на memory-провайдере | тесты/демо                                                                                           |
| Payments      | `@angarika/payments` YooKassa | RUB, проверка статуса через API, таймаут, idempotence-key; требует IP-фильтрации на маршруте/прокси                      | YooKassa tests (скелет сверен со спекой, не с живым кабинетом)                                      | реальные платежи после проверки в тестовом кабинете                                                  |
| Billing store | `@angarika/billing` memory    | `BillingStore`, атомарные сценарии в памяти; эталон поведения                                                            | `describeBillingStoreContract`                                                                      | тесты/эталон                                                                                         |
| Billing store | `@angarika/billing/sqlite`    | `BillingStore` на SQLite; транзакции, inbox/outbox/ledger                                                                | `describeBillingStoreContract`                                                                      | локальный single-node production                                                                     |
| Migrations    | `@angarika/migrations/sqlite` | checksum, строгий порядок, rollback, транзакция на миграцию                                                              | migration tests                                                                                     | SQLite-приложения                                                                                    |
| Transport     | `@angarika/node`              | Fetch-совместимый HTTP, graceful shutdown, health                                                                        | node transport tests                                                                                | Node single-node                                                                                     |
| Transport     | `@angarika/websocket`         | WebSocket поверх `ws`; WS route compatibility                                                                            | transport tests                                                                                     | realtime-комнаты/hub                                                                                 |

## Правила замены

Граница доказанности: сьюты из `@angarika/testing` есть для storage,
rate-limit, queue (базовый профиль, at-least-once, DLQ) и billing store.
Для mail, migrations, node-транспорта и WebSocket второго адаптера и общего
сьюта пока нет — это остаток критерия 6 `framework-finish.md`, а не
заявленная гарантия.

- Адаптер зависит от своего контракта и фундамента, но не от другого адаптера.
- `QueuePort` не обещает exactly-once: at-least-once допускает повтор;
  идемпотентный эффект живёт в доменном хранилище (billing inbox/ledger).
- Порт добавляется, когда есть второй адаптер или внешний потребитель с
  отличающимся контрактом; спекулятивный порт не вводится.
- `StoragePort` — KV для кэша/сессий, не транзакционная БД для доменных счетов;
  для биллинга используется `BillingStore`.
- Смена адаптера не меняет ожидаемого поведения или сразу сообщает, каких
  гарантий не хватает (тип профиля + контрактный сьют + эта колонка).

См. [составную архитектуру](design/composable-architecture.md).
