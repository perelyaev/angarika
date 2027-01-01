# @angarika/admin

## 4.1.0

### Minor Changes

- c81720a: SQLite-хранилище Admin переехало в `@angarika/sqlite` (`SqliteAdminStorage`,
  `createSqliteAdminStorage`, `openAdminDatabase`, `ADMIN_SCHEMA_VERSION`).
  `@angarika/admin` больше не импортирует `node:sqlite` и не держит собственную
  схему: без `options.storage` он берёт `@angarika/sqlite` (необязательный peer)
  или `options.sqliteStorage`. Поведение по умолчанию не изменилось.

### Patch Changes

- Updated dependencies [c81720a]
  - @angarika/sqlite@3.37.0

## 4.0.0

### Major Changes

- 5315949: Публичный API `Admin` переведён на async. `listAudit`, `listSessions`,
  `revokeSession`, `revokeAllSessions`, `listUsers`, `setUserRole`,
  `setUserDisabled`, `mfaStatus`, `startMfaEnrollment`, `confirmMfaEnrollment`,
  `pruneAudit` и `exportAudit` теперь возвращают Promise (как и ранее async
  `changePassword`, `createUser`, `resetUserPassword`, `disableMfa`). Обработчики
  `handleSession`, `handleManifest`, `handleSystem` и `handleLogout` тоже async.

  Сервисы `AdminAuthService`, `AdminSecurityService` и `AdminCommandExecutor`
  принимают зависимости, возвращающие значение или Promise (`MaybePromise`), и
  `await`-ят их — это готовит runtime к async-портам и PostgreSQL. Текущие
  SQLite-хранилища остаются синхронными, поэтому `createAdmin` и `Admin.close()`
  по-прежнему синхронны: bootstrap владельца и стартовая очистка аудита
  выполняются в конструкторе, а для будущих async-портов готовность инициализации
  (`#ready`) ожидается каждым публичным методом.

  Потребителям нужно `await`-ить публичные методы `Admin`; семантика, ошибки и
  типы результатов не меняются.

### Minor Changes

- 5c44176: `AdminOptions.storage` и `AdminOptions.transaction` принимают внешний набор
  портов (`AdminStoragePort`: users/sessions/audit/mfa) и транзакционную
  границу. С ними `Admin` работает без встроенного SQLite — так подключается
  PostgreSQL-профиль через `@angarika/postgres`. Без `storage` поведение
  прежнее: SQLite открывается из `databasePath`.

## 3.40.0

### Minor Changes

- 54bc04a: Команды поддерживают `Idempotency-Key` и outbox: `AdminOptions.idempotency`
  и `outbox` принимают структурные порты, совместимые с `@angarika/db`. Повтор ключа с тем
  же body отдаёт сохранённый ответ, другой body — 409; успешные команды пишут
  событие `admin.command` в outbox (best-effort).

### Patch Changes

- 532a6ed: Вход, второй фактор и выход вынесены в `AdminAuthService`: логин, MFA-челлендж,
  rate-limit политика и logout больше не живут в `Admin`. Публичный API не
  изменился.
- 3ae96be: Исполнение команд вынесено в `AdminCommandExecutor`: origin/session,
  capability, CSRF, разбор body, валидация схемы, аудит и ошибки больше не
  живут в `Admin.handleCommand`. Публичный API не изменился.
- 3efbec0: Реестр команд, панелей и ресурсов вынесен в `AdminDeclarations`:
  регистрация, проверка ссылок, capabilities и сборка манифеста больше не
  размазаны по `Admin`. Публичный API не изменился.
- d6e1995: `handleResourceList` вынесен в `AdminResourceExecutor`: origin/session,
  read-capability, валидация query и запуск доменного `list.run` больше не
  живут в `Admin`. Публичный API не изменился.
- 002aa15: Смена пароля и управление вторым фактором вынесены в `AdminSecurityService`;
  TOTP-состояние пользователя обновляется через `AdminMfaStore`. `admin.ts`
  сократился до фасада и общих helpers.
- 6a07ecc: Доступ к пользователям и RBAC вынесен в `AdminUserStore`: SQL и маппинг
  строк больше не живут в `Admin`. Публичный API и поведение не изменились.

## 3.39.0

### Minor Changes

- 808fe18: `createAdminFeature({ basePath })` переносит Admin API на явный префикс
  (например `/admin/api`). Явный `basePath` не регистрирует глобальный
  `/api/*`: админка не перехватывает API приложения, а JSON-404 остаётся только
  под самим префиксом. Без опции поведение прежнее (`/api`).
- 808fe18: `RateLimitPort` получил `peek` (состояние ключа без учёта попытки) и `reset`
  (сброс окна); в `MemoryRateLimit` добавлен `protectBlocked`: при переполнении
  он вытесняет только истёкшие окна, активные счётчики не сбрасываются флудом
  ключей, а новые ключи получают fail-closed отказ. `peek` и `consume`
  согласованы при смене `limit` на том же ключе.

  `createAdmin({ rateLimiter })` принимает любой порт: admin больше не держит
  собственный Map счётчиков, а использует платформенный лимитер (memory по
  умолчанию, Redis для нескольких инстансов). Попытка входа резервируется через
  `consume` **до** scrypt, поэтому параллельный залп не превышает лимит;
  `Retry-After` ограничен окном политики, даже если часы порта (Redis `TIME`)
  расходятся с локальными.

  Контрактный сьют `describeRateLimitContract` теперь требует `peek`/`reset` и
  проверяет, что `peek` не расходует лимит, не создаёт ключ и не продлевает TTL.

### Patch Changes

- Updated dependencies [808fe18]
  - @angarika/core@3.36.0

## 3.38.0

### Minor Changes

- 79d5439: `createAdminFeature({ basePath })` переносит Admin API на явный префикс
  (например `/admin/api`). Явный `basePath` не регистрирует глобальный
  `/api/*`: админка не перехватывает API приложения, а JSON-404 остаётся только
  под самим префиксом. Без опции поведение прежнее (`/api`).
- 5a86dd8: `RateLimitPort` получил `peek` (состояние ключа без учёта попытки) и `reset`
  (сброс окна); в `MemoryRateLimit` добавлен `protectBlocked`: при переполнении
  он вытесняет только истёкшие окна, активные счётчики не сбрасываются флудом
  ключей, а новые ключи получают fail-closed отказ. `peek` и `consume`
  согласованы при смене `limit` на том же ключе.

  `createAdmin({ rateLimiter })` принимает любой порт: admin больше не держит
  собственный Map счётчиков, а использует платформенный лимитер (memory по
  умолчанию, Redis для нескольких инстансов). Попытка входа резервируется через
  `consume` **до** scrypt, поэтому параллельный залп не превышает лимит;
  `Retry-After` ограничен окном политики, даже если часы порта (Redis `TIME`)
  расходятся с локальными.

  Контрактный сьют `describeRateLimitContract` теперь требует `peek`/`reset` и
  проверяет, что `peek` не расходует лимит, не создаёт ключ и не продлевает TTL.

### Patch Changes

- Updated dependencies [5a86dd8]
  - @angarika/core@3.35.0

## 3.37.0

### Minor Changes

- 7d4da83: Журнал аудита фильтруется по логину актора: `admin.listAudit({ actorUsername })`,
  фильтр `actorUsername` в ресурсе `audit` и в `audit.export`. Совпадение точное,
  строка обрезается по краям и ограничена 64 символами; консоль рисует фильтр
  автоматически по манифесту.

## 3.36.0

### Minor Changes

- c7d96f0: Журнал аудита хранит `actorUsername` — логин актора на момент записи.
  `AdminAuditEvent` получает необязательное поле `actorUsername`, ресурс `audit`
  и выгрузка JSON отдают его рядом с `actorId`; у неудачных анонимных попыток
  входа поля нет. Схема БД доезжает до v6 аддитивной миграцией: старые записи
  читаются без логина.

## 3.35.0

### Minor Changes

- `AdminContentPanelDescriptor.page` (`publish`/`list`/`rollback`):
  контракт публикации страницы целиком и валидация command id в wiring.
