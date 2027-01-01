# План рефакторинга Angarika Admin

Статус: активный рабочий план для отдельной сессии по админке.
Зафиксирован 2026-12-30 по итогам архитектурного ревью.

> Перед началом работы перечитай текущие `AGENTS.md`, `package.json`,
> `docs/admin.md`, `docs/console.md`, `CHANGELOG.md` и тесты admin/console.
> Версия и состояние кода могли измениться после фиксации плана. Все
> утверждения из этого файла сверяй с текущим кодом, а не по памяти.

## Цель

Начать архитектурный рефакторинг админки, не добавляя новых крупных
UX-возможностей. Admin должен стать образцовым потребителем общих
платформенных портов и подготовиться к PostgreSQL, UnitOfWork/outbox и
версии 4.0.

На момент фиксации у admin есть: multi-user owner/editor/viewer, scrypt,
TOTP 2FA/recovery-коды, серверные сессии и отзыв, security/users/audit
панели, media, типизированный контент, блоки, настройки, аудит, миграции
SQLite (`user_version`) и статическая React-консоль.

Известные архитектурные долги (сверить с текущим кодом):

- `packages/backend/admin/src/feature/admin.ts` — около 2,5 тыс. строк и
  множество ответственностей в одном классе;
- собственная `#rateEntries`-механика вместо общего `RateLimitPort`;
- собственная SQLite-схема, миграции, сессии, аудит и пользователи вместо
  общих портов/UnitOfWork;
- нет общей транзакции «команда + аудит + idempotency-запись + outbox» и
  общего idempotency-контракта;
- Admin API жёстко зарегистрирован под `/api/*` с глобальным fallback,
  хотя публичный admin находится по `/admin` (целевой API — `/admin/api`);
- admin не работает на PostgreSQL-профиле.

## Ограничения и договорённости

- Работать маленькими вертикальными PR; не смешивать storage/auth/UI в одном
  изменении.
- Не менять публичный `Admin`-фасад и Admin API без отдельного решения и
  миграционного плана.
- Не ослаблять проверки, не обновлять golden/allowlist без явного
  обоснования; существующие тесты должны оставаться зелёными.
- Не добавлять в admin собственный SQLite/лимитер/парсер, если есть/должен
  быть платформенный порт. Недостающую возможность сначала добавляем в
  платформу (порт + memory/реальный адаптер + контрактный сьют).
- `admin.ts` редактирует один писатель; никаких параллельных веток по нему.
- Никаких Portal, SSO, универсального CRUD, auto-CRUD, passkeys/QR,
  dashboard, command palette до стабилизации портов.
- Сессия не публикует пакеты вручную и не ждёт окончания других сессий:
  добавь changeset к своему пакету и смержи PR в `main`; workflow сам
  версионирует и публикует только затронутые пакеты. Подробности —
  `docs/release-packages.md`.
- Ожидаемые ошибки, секреты и timing-свойства проверяются тестами; фиктивный
  scrypt для неизвестного/отключённого логина и bounded-лимитер сохранить.

## Порядок работ

### PR 1. Зафиксировать поведение

Сначала характеристические/контрактные тесты Admin API:

- login/logout/MFA и second-step;
- CSRF/Origin, rate limit, ошибки/коды;
- capabilities, команды, аудит;
- users/roles;
- settings, resources, content/blocks, media, preview/publish.

До рефакторинга всё зелёное. Это страховка, что перенос кода не меняет
поведение незаметно.

### PR 2. Rate limit → `RateLimitPort`

- убрать собственную `#rateEntries`-механику из `Admin`;
- использовать общий порт (bounded memory; Redis для multi-instance);
- политика ключей `IP + username`, IPv6 /64, формат 429/Retry-After остаются
  продуктовыми;
- сохранить фиктивный scrypt и одинаковый ответ/время для неизвестного,
  отключённого и существующего логина;
- тесты: bounded memory, повторные попытки, успех очищает счётчик,
  timing/перечисление пользователей, Redis/несколько процессов.

### PR 3. `basePath` Admin API

- `createAdmin`/feature принимает `basePath`; целевое значение `/admin/api`;
- по умолчанию допустима совместимость, но docs-site должен использовать
  явный `/admin/api`;
- при явном `basePath` не регистрировать глобальный `/api/*` fallback и не
  перехватывать API приложения;
- консоль берёт API base из конфигурации/манифеста;
- проверить `/admin` и `/admin/api` на одном origin с публичным сайтом:
  service worker не контролирует админку, admin API — no-store.

### PR 4. Распил `admin.ts`

По границам ответственности, сохраняя `Admin` как тонкий фасад:

- Auth/MFA/Password;
- Sessions/CSRF;
- CommandExecutor;
- AuditStore;
- Users/RBAC;
- Panels/Manifest;
- Media/Resources;
- AdminStorage.

### PR 5. Порты и UnitOfWork

Сначала зафиксировать контракты в `@angarika/db`, затем:

- `SessionStore`, `AuditStore`, `UserStore`, `CredentialStore`, `MediaStore`;
- реализации memory/SQLite/PostgreSQL + общие контрактные сьюты;
- UnitOfWork/outbox/idempotency в `@angarika/db`/адаптерах;
- перевод admin/settings на общий storage-порт и одну транзакцию:
  `домен + аудит + idempotency + outbox`;
- контракт транзакции должен принимать `tx` Prisma 8 для будущего data-layer;
- admin больше не импортирует `node:sqlite` напрямую и не держит собственную
  схему вне общего storage-слоя.

## Критерий завершения первого цикла

- Контрактные тесты Admin API зелёные.
- Rate limit использует `RateLimitPort`; memory bounded и Redis-вариант
  проходят тесты.
- `/admin/api` работает через `basePath`; глобальный fallback не мешает
  приложению.
- `admin.ts` разбит на сервисы; публичный API не изменён.
- Session/Audit/User/Credential/Media работают через порты; memory/SQLite/
  PostgreSQL проходят общий сьют.
- Транзакция «команда + аудит + idempotency + outbox» проверена тестами
  отказов/повторов.

## После рефакторинга

Только после готовности портов/UnitOfWork/PostgreSQL:

1. TOTP QR + passkeys/WebAuthn.
2. Dashboard/health/audit/очереди.
3. `defineEntity`/auto-CRUD для простых справочников.
4. i18n/EN, command palette, улучшение блоков/медиа.
5. SDK панелей/ресурсов/команд и Portal-ready Admin API.

## Связанные документы

- `docs/admin.md`, `docs/console.md`, `docs/settings.md`
- `docs/design/composable-architecture.md`
- `docs/blocks.md`
- `docs/migration-3.0.md` (общая политика совместимости)
