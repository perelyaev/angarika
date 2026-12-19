# ADR 0007: @angarika/billing — счета, ledger и надёжные эффекты

Статус: принято; реализованы ADR, миграция `002_billing_schema`,
`createBilling`, inbox-консьюмер и `pollOutbox`.

## Контекст

`@angarika/payments` заканчивается на `PaymentProvider` и `PaymentEvent`.
Приложению нужны счета, попытки оплаты и ledger, а также гарантия, что
бизнес-эффект и подтверждение платёжного события не разъедутся при падении
или повторной доставке. Очередь сама по себе этого не решает: она даёт
at-least-once доставку, но не транзакционную идемпотентность эффекта.

## Решение

### Отдельный продуктовый пакет

- `@angarika/billing` — отдельный продуктовый пакет поверх
  `@angarika/payments`. Счета, попытки оплаты, ledger, inbox/outbox не
  протекают в платёжный коннектор.
- `customerId` — строка из хост-приложения; биллинг не зависит от
  `@angarika/auth` и не знает, как устроены пользователи.
- Транзакционные домены получают собственный SQLite-адаптер
  (`node:sqlite`), а не `StoragePort`: `StoragePort` остаётся для
  нетранзакционных данных (кэш, сессии, заметки). Это закрепляет прецедент
  `queue-sqlite` как общий принцип.
- Runtime сейчас принимает открытое `DatabaseSync` в `createBilling`: это
  Node-only деталь адаптера, а не переносимый доменный контракт. Публичный
  API не реэкспортирует типы `node:sqlite`; при появлении второго runtime
  адаптер скроется за прозрачным интерфейсом (id/числа/строки). На каждом
  переданном соединении `createBilling` включает `PRAGMA foreign_keys = ON`.
- Миграции — через `@angarika/migrations` с checksum и строгим порядком.
  Идентификатор `002_billing_schema` выбран после `001_queue_schema`, чтобы
  биллинг можно было добавлять в уже мигрированную БД очереди.

### Два слоя семантики

1. **Доставка (очередь):** at-least-once. Событие может прийти повторно
   после падения воркера или между enqueue и apply.
2. **Применение (inbox биллинга):** exactly-once на уровне результата.
   `UNIQUE` по провайдер-префиксному `event_id` среди разрешённых исходов
   не даёт применить событие дважды; повтор гасится как `duplicate`.

Это complementary-слои: очередь отвечает за доставку, inbox — за
идемпотентность бизнес-эффекта. Биллинг-консьюмер обязан пройти
`describePaymentEventConsumerContract` из `@angarika/payments/testing`;
он становится первым внешним потребителем этого контракт-сьюта.

### Связка PaymentEvent ↔ invoice

При `startPayment` биллинг передаёт провайдеру собственные метаданные:

- `billingInvoiceId` — id счёта;
- `billingAttemptId` — id попытки оплаты, выбранный вызывающим.

Для ЮKassa метаданные верифицируются через `getPayment` (тот же принцип
«метаданные только из API, поля вебхука не протекают»). Входящее событие
сопоставляется с `billing_payment_attempts` по `attemptId` и проверяется
тройное совпадение валюты (`invoice.currency === attempt.currency ===
event.currency`) и суммы (`event.amount === attempt.amount`). Событие без
указания на существующий invoice/attempt, с неизвестным id или с
расхождением — это `mismatch`, а не повод применять эффект вслепую.

### Ack-цепочка

Термины «ack провайдера» и «ack очереди» различаются:

1. HTTP-провайдер получает `200` после durable enqueue в очередь
   (поведение payments B2).
2. Очередь считает сообщение обработанным только после commit транзакции
   биллинга.
3. Падение между enqueue и apply → очередь redelivers; inbox гасит
   повтор по `event_id`.
4. Падение после commit эффекта, но до ack очереди → redelivery, снова
   `duplicate`; эффект уже в ledger.

### startPayment и сетевые вызовы

- Владелец `attemptId` — вызывающий (как `idempotencyKey` в
  `createPayment`), не автоинкремент. Ретрай клиента после сетевого сбоя
  должен передать тот же `attemptId`.
- Идемпотентный ключ платежа детерминированно выводится из invoice и
  attempt; повторный `startPayment` с тем же `attemptId` возвращает
  существующий платёж.
- Сетевые вызовы — вне транзакций:
  `txn₁ (invoice + pending attempt) → commit → provider.createPayment →
txn₂ (сохранить provider payment id и paymentUrl)`.
  Падение между `createPayment` и `txn₂` оставляет attempt в `pending` без
  provider-id; повторный `startPayment` с тем же attemptId вызывает
  провайдера с тем же idempotency key и получает тот же платёж.
  Это обязательный тест: сбой между вызовом и `txn₂` → повтор возвращает
  существующий провайдер-платёж.

### Inbox — наблюдаемая очередь разбора

`billing_inbox_events` — журнал исходов, а не только таблица дедупа. Строка
несёт `event_id` (префикс провайдера: `<provider>:<provider_event_id>`),
провайдера, исходный `provider_event_id`, тип, `payment_id`, ссылки
`invoice_id`/`attempt_id`, `status`, `reason`, `raw_body`, время получения
и обработки.

Статусы закрытого union:

- `applied` — эффект и ledger закоммичены;
- `duplicate` — событие с уже разрешённым `event_id` пришло повторно;
  пишется отдельная наблюдаемая строка, применённый результат не меняется;
- `mismatch` — нет/metadata не указывает на invoice, сумма/валюта/провайдер
  не сошлись и т.п.;
- `failed` — терминальная ошибка применения после успешной валидации.
- `waiting` — не терминальное `payment.pending`/`payment.awaiting_capture`:
  событие принято и продублировано не будет, но ledger-эффекта ещё нет и
  человека звать не нужно.

Partial unique index `billing_inbox_one_resolution` по `event_id` для
`status IN ('applied', 'mismatch', 'failed', 'waiting')` гарантирует единственное
разрешение события; строки `duplicate` не участвуют в индексе и служат
аудитом повторных доставок. `mismatch` и `failed` — terminal-pending:
провайдер уже получил 200 после enqueue, автоматического ретрая не будет;
строка ждёт человека. Для разбора предусмотрена сервисная функция
`listInbox({ status })`.

Транзиентная ошибка хранилища → транзакция откатывается, строка не
фиксируется, очередь redelivers. Исходы `applied/mismatch/failed` коммитятся
в отдельных транзакциях без частичного применения.

### Outbox — надёжные side effects

- Ключ идемпотентности эффекта — `effect_key`, например
  `${eventId}:${effectType}`; он уникален. Повторная доставка не дублирует
  письмо/вебхук (например, `Message-Id` письма).
- Обработка — в порядке вставки per-invoice (`ORDER BY id` при выборке),
  SQLite даёт это дёшево; следующий эффект счёта не обгоняет предыдущий.
- Воркер — собственная функция `poll` у `createBilling`, не новый порт:
  интервала/второй реализации для порта нет. Биллинг-эффекты не зависят от
  того, запустил ли хост `queue:work`.
- Доставка at-least-once; эффект обязан быть идемпотентным по
  `effect_key`. В строке есть `status` (`pending|delivered|dead`),
  `attempts`, `next_attempt_at`, `last_error`, `delivered_at`.
  Мёртвые эффекты наблюдаемы через `listDead()` (id, effect_key, invoice_id,
  тип, payload, attempts, last_error).
- `pending`-эффект переживает рестарт процесса: после reopen БД
  `pollOutbox` подбирает закоммиченную строку; повторный poll её уже не
  видит. Это отдельный тест от restart-теста inbox/ledger.
- **`dead` отпускает per-invoice барьер:** после статуса `dead` порядок
  последующих эффектов этого счёта не гарантируется — следующий эффект может
  быть доставлен без предыдущего. Это осознанный выбор: dead требует человека,
  а копить очередь за ним нельзя. Восстановление — ручной разбор через
  `listDead()`. Не «чинить» это молча ни в сторону блокировки, ни в сторону
  авто-пропуска.
- `dead`-payload и `reason` накапливаются осознанно (как DLQ) и пока не имеют
  retention; при росте объёма нужна та же политика, что у inbox. Backoff
  экспоненциальный без cap, но ограничен `maxOutboxAttempts`; при появлении
  сетевых провайдеров эффектов может понадобиться cap/Retry-After.

### Ledger — иммутабельность и traceability

`billing_ledger_entries` — append-only. SQLite-триггеры `BEFORE UPDATE` и
`BEFORE DELETE` делают `RAISE(ABORT, ...)`; тест «attempt UPDATE/DELETE
падает» пиннингует это физически. Каждая проводка несёт `invoice_id`,
`attempt_id`, `inbox_id` (applied-строку), `event_id`, `entry_type`,
знаковую сумму и валюту. Положительная сумма — начисление, отрицательная —
компенсирующая проводка (возвраты в следующем срезе). Invoice statuses
закрыты: `open | partially_paid | paid | partially_refunded | refunded |
void`; refund-статусы зарезервированы под компенсирующие проводки.
`UNIQUE(inbox_id, entry_type)` и `UNIQUE(event_id, entry_type)` — вторая
линия защиты от дубля ledger.

## Схема `002_billing_schema`

Таблицы (полные DDL и CHECK-ограничения — в
`packages/backend/billing/src/migrations.ts`):

- `billing_invoices` — строковый `customer_id`, closed `status`, `currency`
  (ISO 4217, заглавные), `total_minor`. `total_minor` равен сумме
  `billing_invoice_items.amount_minor`; сервис проверяет и пишет итог в той же
  транзакции, что и строки счёта. `id` — `TEXT PRIMARY KEY` (SQLite создаёт
  для него unique autoindex): invoiceId уникален, повторный/конкурентный
  `createInvoice` с тем же id не создаёт второй счёт; runtime проверяет
  существующий id до INSERT и отдаёт `BillingError('conflict')` (наследник
  `RangeError`, для совместимости), а PK остаётся последней защитой при гонке.
- `billing_invoice_items` — строки счёта с `quantity`,
  `unit_amount_minor`, `amount_minor = quantity * unit_amount_minor` и
  позицией.
- `billing_payment_attempts` — вызывающий задаёт `id`; провайдер,
  детерминированный `idempotency_key`, сумма/валюта, closed `status`,
  nullable `provider_payment_id`/`payment_url` до `txn₂`;
  `UNIQUE(provider, idempotency_key)` и partial unique по
  `(provider, provider_payment_id)`.
- `billing_inbox_events` — журнал исходов с provider-префиксным `event_id`,
  `status`, `reason`, `raw_body`, ссылками и partial unique
  `billing_inbox_one_resolution`.
- `billing_ledger_entries` — append-only, `event_id`/`attempt_id`/`inbox_id`,
  signed `amount_minor`, triggers на UPDATE/DELETE.
- `billing_outbox` — `effect_key UNIQUE`, `invoice_id`, `inbox_id`,
  `effect_type`, `payload_json`, статус/попытки/ошибка.
- `listInbox`/`listLedger`/`listDead` сейчас ограничиваются `limit` без
  курсора: объём ограничен срезом/retention; при росте появится cursor-
  пагинация, форма ответа станет страницей.

## Деньги

Runtime `@angarika/billing` принимает только целые минорные единицы
(`Number.isSafeInteger`, строго положительные суммы платежей/позитивную
итоговую сумму; `currency` — три заглавные латинские буквы). Invoice
`total_minor` равен сумме `line.amount_minor = quantity * unit_amount_minor`.
Decimal-строки провайдера (`"100.00"`) не парсятся в биллинге: единственная
точка конверсии — `@angarika/payments` (YooKassa snapshot/getPayment), где
`Math.round(Number(value) * 100)` уже покрыт тестом. В ledger попадают только
целые minor units.

## HTTP-маршруты

HTTP-адаптер живёт в subpath **`@angarika/billing/http`**; корневой импорт
остаётся сервисным Node-only слоем. Runtime использует типизированный
`BillingError` с кодами `invalid | conflict | not_found` (наследник
`RangeError` для обратной совместимости); HTTP маппит по коду: 400/409/404.

- `createInvoiceRoute` / `getInvoiceRoute` / `startPaymentRoute`:
  `customerId(ctx)` и `canAccessInvoice(ctx, invoice)` — обязательные
  host-колбэки; нет customerId → 401, чужой/неизвестный invoice → 404.
  HTTP требует клиентский `invoiceId`: повтор того же содержимого возвращает
  существующий счёт (`200`), тот же id с другим customer/currency/items — `409`.
- `invoiceId` глобально проверяем на существование: `409` при том же id с
  другим содержимым раскрывает факт существования чужого счёта (содержимое не
  раскрывается). Это цена идемпотентного ключа, скоупленного на владельца;
  поэтому в README рекомендуется непредсказуемый id (`inv_` + random-суффикс),
  а demo-скрипт генерирует его через `crypto.randomUUID()`.
- `startPaymentRoute`: повтор с тем же `attemptId` идемпотентен. Сетевой сбой
  провайдера/сбой после `createPayment` → `502` с телом
  `{ "error": "payment_provider_unavailable", "retryWithSameAttemptId": true }`;
  клиент обязан повторить с тем же `attemptId`, а не генерировать новый.
  Provider-вызов идёт внутри HTTP-запроса; у ЮKassa default timeout 30 000 мс,
  клиентский таймаут должен быть больше/уметь ретраить по тому же attemptId.
- `listInboxRoute` / `listDeadRoute` — только read-only GET и только с
  обязательным `admin(ctx)`; отсутствие колбэка бросает `TypeError` при
  монтировании. Лимит по умолчанию маленький (20). Маршруты отдают сырые
  события (включая `rawBody`/payload), поэтому защита и аудит — целиком на
  хосте; в публичном demo это `DEMO_TOKEN` с ролью admin.
- Ошибки 4xx идут штатным JSON ядра; 502 startPayment — явный JSON с
  `retryWithSameAttemptId`. Сырые provider-ответы наружу не отдаются.
- Вебхук не дублируется: demo монтирует `createPaymentWebhookRoute(provider,
{ queue })` с `rawBody: true`; `200` только после durable enqueue, queue
  worker применяет `billing.apply`, ack очереди — после commit.

Demo (`demo/backend/billing.ts`) — первый живой потребитель:
`payments webhook → SQLite queue → billing inbox/ledger → outbox poll`, с
dev-only скриптом `demo/scripts/billing-simulate.mjs` для подписанного
memory-вебхука. В demo `PAYMENTS_WEBHOOK_SECRET` берётся из env; без него
генерируется эфемерный секрет и пишется в лог (только memory-provider).

`down` удаляет триггеры и таблицы в обратном порядке; миграция применяется
раннером `@angarika/migrations` одной транзакцией и проверяется checksum.

## Вне первого среза

Подписки, автосписания, возвраты как API, налоги, скидки, dunning,
многоскладская/многовалютная бухгалтерия, UI/админка. Ledger уже допускает
компенсирующие проводки и refund-статусы, чтобы не перерезать этот путь.

## Последствия

- Новый публичный пакет; публикация после `payments`/`migrations`/
  `storage-sqlite` по `PUBLISH_ORDER`.
- Биллинг использует собственный SQLite-adapter и транзакции, а не
  `StoragePort`; это осознанный прецедент для других транзакционных доменов.
- Гарантия exactly-once относится к результату применения и ledger;
  доставка/побочные эффекты остаются at-least-once и требуют идемпотентных
  получателей.
