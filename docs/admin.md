# Admin API и серверная основа `@angarika/admin`

Пакет делит границу на две точки входа:

- `@angarika/admin` — браузерно-безопасный контракт: типы провода, ошибки,
  `defineAdminCommand`, `AdminCommandError`, константы `ADMIN_API_VERSION`,
  `ADMIN_SESSION_COOKIE`, `ADMIN_CSRF_HEADER`. Не импортирует `node:*`, ядро
  или React.
- `@angarika/admin/feature` — серверный runtime и привязка к `@angarika/core`:
  `createAdmin`, `Admin`, `createAdminFeature`, `hashAdminPassword`,
  `verifyAdminPassword`, `registerSettingsAdmin`. Использует `node:sqlite`,
  поэтому нужен Node.js 24+.

Имя пакета — одно слово по [ADR 0009](adr/0009-api-naming.md); границу
«контракт/сервер» задают точки входа, а не отдельные имена пакетов.

## Асинхронный API

Публичные методы `Admin` возвращают Promise и требуют `await`:
`listAudit`, `listSessions`, `revokeSession`, `revokeAllSessions`, `listUsers`,
`setUserRole`, `setUserDisabled`, `mfaStatus`, `startMfaEnrollment`,
`confirmMfaEnrollment`, `pruneAudit`, `exportAudit`, а также ранее async
`changePassword`, `createUser`, `resetUserPassword`, `disableMfa`. Ошибки
публичных методов приходят rejection'ом с теми же кодами и сообщениями, что и
раньше. `createAdmin` и `admin.close()` синхронны.

## Быстрый старт

```ts
import { createApp } from '@angarika/core';
import { createAdmin, createAdminFeature, registerSettingsAdmin } from '@angarika/admin/feature';
import { createSettings, createSqliteSettingsStore, defineSettings } from '@angarika/settings';
import { z } from 'zod';

const settings = createSettings({
  definition: defineSettings({
    siteTitle: { schema: z.string().min(1).max(80), default: 'Angarika', label: 'Название' },
  }),
  store: createSqliteSettingsStore({ path: '/var/lib/angarika/settings.sqlite' }),
});

const admin = createAdmin({
  passwordHash: process.env.ADMIN_PASSWORD_HASH!, // hashAdminPassword(...) один раз офлайн
  allowedOrigins: ['https://admin.angarika.ru'],
  databasePath: '/var/lib/angarika/admin.sqlite',
  app: { name: 'angarika.ru', version: '3.1.0', buildTime: '2026-12-23T10:00:00.000Z' },
});
registerSettingsAdmin(admin, settings, { title: 'Настройки сайта' });

const app = createApp().mount(createAdminFeature(), { admin });
// on shutdown: admin.close()
```

Пароля по умолчанию нет; `createAdmin` принимает только scrypt-хеш от
`hashAdminPassword` (или `isAdminPasswordHash` для проверки). Хеш и параметры
scrypt — часть конфигурации, не исходники UI. TTL сессии по умолчанию 12 часов,
лимит входа — 10 неудачных попыток на IP за 15 минут, cookie —
`HttpOnly; Secure; SameSite=Strict`.

Счётчики перебора живут в платформенном `RateLimitPort`
(`createAdmin({ rateLimiter })`): по умолчанию bounded memory-лимитер, для
нескольких инстансов — `createRedisRateLimit`. Admin использует `peek` для
проверки блокировки по IP, `consume` — как атомарную резервацию попытки пары
«IP + логин» до scrypt, и `reset` для этой пары после успешного входа.
Резервация до scrypt закрывает гонку: параллельный залп не проскакивает
`peek` всем составом и не выполняет scrypt сверх лимита. Ключи продуктовые:
IPv6 агрегируется до /64, неудачи по IP и по паре «IP + логин» считаются
раздельно, ответ — 429 с `Retry-After`, ограниченным окном политики (часы
порта могут расходиться с локальными).

`passwordHash` нужен только для первого запуска: он записывается владельцу в
`_angarika_admin_users`, а дальше пароль меняется из панели «Безопасность» и
env-переменная больше не требуется. Повторный запуск без `passwordHash`
использует хеш из SQLite.

## Провод

Префикс Admin API задаётся `createAdminFeature({ basePath })`. По умолчанию
это `/api` (совместимость): все `/api/*` отвечают JSON, включая неизвестные
маршруты и неверный метод. Для публичной админки удобнее явный
`basePath: '/admin/api'`: тогда админка не регистрирует глобальный `/api/*` и
не перехватывает API приложения, а JSON-404 остаётся только под самим
префиксом. Значение нормализуется на старте (`/admin/api`, без хвостового `/`,
`?`, `#` и двойных слэшей), некорректное — `TypeError`.

Консоль вычисляет базу API из URL своего бандла: по `/admin/app.js` она ходит в
`/admin/api`, по `/app.js` — в `/api`, поэтому `basePath: '/admin/api'` и
раздача SPA с `/admin/` согласованы без конфигурации. SPA-fallback не должен
перехватывать admin-маршруты. Успех:
`{ ok: true, apiVersion: 1, data }`. Ошибка:
`{ ok: false, apiVersion: 1, error: { code, message, issues?, requestId } }`.
`requestId` равен `x-request-id`; ответы имеют `Cache-Control: no-store`.
Стектрейсы и внутренние тексты исключений клиенту не отдаются.

| Маршрут                        | Поведение                                                                   |
| ------------------------------ | --------------------------------------------------------------------------- |
| `GET /api/session`             | Анонимная сессия или `{ authenticated: true, actor, csrfToken, expiresAt }` |
| `POST /api/session`            | Вход по паролю; проверяет `Origin`, выдаёт cookie и CSRF                    |
| `DELETE /api/session`          | Выход; требует `Origin` и CSRF, удаляет серверную запись                    |
| `GET /api/manifest`            | Навигация, панели и команды, доступные актору                               |
| `POST /api/commands/:id`       | Выполнение объявленной команды; для мутации нужны `Origin` и CSRF           |
| `POST /api/resources/:id/list` | Read-only страница `AdminResource`: `{ cursor?, limit?, filters? }`         |
| `GET /api/system`              | Версия admin/app, health, buildTime, startedAt, uptime                      |
| прочие `/api/*`                | JSON `not_found`/`method_not_allowed`, а не HTML                            |

Коды ошибок: `invalid_credentials`, `unauthenticated`, `session_expired`,
`forbidden`, `csrf_failed`, `origin_failed`, `validation_error`,
`invalid_input`, `conflict`, `command_failed`, `not_found`,
`method_not_allowed`, `rate_limited`, `internal_error`.

## Команды и capabilities

`defineAdminCommand({ id, title, description?, capability?, mutates?, danger?,
input?, run, auditDetails? })`:

- `id` — сегменты через точку (`settings.update`), дубли отклоняются;
- `input` — Standard Schema V1 входа; `run(input, { actor, requestId, now })`
  получает проверенное значение;
- `mutates` по умолчанию `true`: требуется активная сессия, разрешённый
  `Origin`, заголовок `x-csrf-token` и capability. `mutates: false` — read
  команда без CSRF и без записи в аудит;
- capability проверяется на сервере при каждом вызове; манифест лишь скрывает
  недоступные команды и панели. Владелец по умолчанию получает все
  объявленные capability; `options.capabilities` задаёт явный список, `*`
  означает все;
- `run` бросает `AdminCommandError(code, message, { issues? })` для
  ожидаемых ошибок (`validation_error`, `invalid_input`, `conflict`,
  `forbidden`, `not_found`, `command_failed`). Иные исключения — `500
internal_error`, их текст не попадает в ответ;
- `auditDetails(output)` возвращает только метаданные (ключи, версию,
  результат). Ввод, значения настроек, пароли и токены туда не пишутся.

`AdminCommandError` и `defineAdminCommand` импортируются из корня
`@angarika/admin`, runtime-регистрация — через `admin.registerCommand`.

### Идемпотентность и outbox

`createAdmin({ idempotency, outbox })` принимает порты `@angarika/db`:

- запрос с заголовком `idempotency-key` выполняется один раз; повтор с тем
  же телом возвращает сохранённый ответ, другое тело — `409 conflict`,
  параллельный запрос — `409 conflict` (in progress);
- TTL записи — `idempotencyTtlMs`, по умолчанию 24 часа;
- успешная команда пишет событие `admin.command` в outbox
  (`{ commandId, actorId, requestId, output }`); сбой outbox не меняет ответ
  команды.

## Манифест и настройки

`GET /api/manifest` возвращает `{ apiVersion, actor, navigation, panels,
commands }`. Навигация и панели сортируются по `order`; встроенная панель
`system` требует `system.read`. Описание панели — данные, не исполняемый код:
для настроек это `kind: 'settings'` с подписями и типами полей, `command:
'settings.update'` и `readCommand: 'settings.read'`.

`registerSettingsAdmin(admin, settings, { prefix?, title?, description?,
readCapability?, writeCapability?, order? })`:

- регистрирует read-команду `<prefix>.read` (по умолчанию `settings.read`),
  мутирующую `<prefix>.update` и панель с тем же id;
- маппит `SettingsValidationError` в `validation_error` с путями
  `['values', ...path]`, `SettingsConflictError` — в `409 conflict`;
- пишет в аудит только `changedKeys` и `version`, не значения;
- подписи, типы полей и `default` берутся из `settings.describe()`.

Публичный сайт читает те же настройки через `@angarika/settings` и ничего не
знает о сессиях, командах и манифесте.

## Готовая консоль

`@angarika/console` — статический React SPA для этого API: форма входа,
навигация по манифесту, настройки с `expectedVersion` и экран «О системе».
Пакет не импортирует `@angarika/admin/feature` в браузере: SPA общается с
сервером только по HTTP-контракту.

```ts
import { serveStatic } from '@angarika/node';
import { CONSOLE_ASSETS_DIR } from '@angarika/console';

app.get('/*', serveStatic({ root: CONSOLE_ASSETS_DIR, spa: true }));
```

Статику консоли нужно монтировать на отдельном origin после Admin API-фичи;
подробности и ограничения — в [console.md](console.md).

## AdminResource и журнал аудита

`defineAdminResource({ id, title, description?, readCapability, fields, filters?,
list: { input, run } })` — декларативный read-only список. `fields` задают
колонки и их представление (`text`, `code`, `datetime`, `badge`, `boolean`,
`number`, `json`); у `badge` можно указать `valueLabels` и `tones`
(`success`/`warning`/`danger`). `filters` — только разрешённые
`text`/`select`-фильтры с options. `list.input` — Standard Schema запроса
`{ cursor?, limit?, filters? }`, `list.run(query, ctx)` возвращает публичные
DTO `{ items, nextCursor? }`.

`admin.registerResource(resource, { id?, title?, description?, order? })`
регистрирует ресурс и панель `kind: 'resource'` в манифесте. Серверный
обработчик `POST /api/resources/:id/list` проверяет сессию, `Origin`,
`readCapability` и вход схемой; CSRF для чтения не нужен. Ошибка схемы —
`validation_error` с `issues`, неизвестная capability — `403 forbidden`,
неизвестный ресурс — `404 not_found`.

Встроенный журнал:

```ts
import { registerAuditAdmin } from '@angarika/admin/feature';
registerAuditAdmin(admin);
```

Ресурс `audit` требует `audit.read`, отдаёт `at`, `actorId`, `actorUsername`
(логин на момент записи), `commandId`, `result` (badge с подписями
«успех»/«ошибка»), `errorCode`, `requestId`, `details` и фильтры `result`
(select), `commandId` и `actorUsername` (точное совпадение по логину).
Страницы идут по `nextCursor`; новые записи первыми.
`await admin.listAudit({ limit, before, result?, commandId?, actorUsername? })`
остаётся низкоуровневым доступом для тестов и будущих экранов. Консоль рисует
такой ресурс универсальной таблицей с серверной пагинацией и фильтрами — без
доменных типов в UI.

## Контентный слой

Контракт также содержит панель `kind: 'content'`: `model`, `fields`
(`text`/`textarea` с `maxLength` и `required`), `commands` (`read`,
`saveDraft`, `publish`, `rollback`, `history`, `preview`) и необязательный
`previewUrl`. Это не универсальная CMS: модель и схема полей объявляются кодом,
UI только рисует форму. Черновик можно сохранять неполным; публикация проверяет
обязательные поля, создаёт неизменяемую ревизию и атомарно переключает
указатель опубликованного. Откат — публикация старой ревизии как новой, а не
переписывание истории. Предпросмотр использует короткоживущий токен и тот же
публичный рендерер с `noindex` и `no-store`. Реализация для лендинга
`angarika.ru` — в `docs-site/app/lib/site-content*.ts`; контракт не знает её
доменных полей.

Если страница собрана из нескольких слоёв (тексты + секции), панели могут
объявить `pagePreviewCommand`: одна команда создаёт связанные токены и отдаёт
URL вида `/preview?token=…&blocks=…`, а публичный сервер накладывает оба
черновика сразу. Обычные `preview` слоёв остаются совместимыми.

Цельная публикация описывается необязательным полем `page` у content-панели:
`{ publish, list, rollback }`. `publish` публикует тексты и секции вместе и
записывает пару ревизий, `list` возвращает историю публикаций страницы,
`rollback` принимает `{ publicationId }` и возвращает оба слоя к этой паре.
Так «страница» становится единицей публикации, хотя хранилища текстов и секций
остаются раздельными; при сбое второго шага первый компенсируется откатом.
Регистрация проверяет, что все три команды объявлены (`assertCommandWiring`).

Публикация умеет откладываться: приложение принимает `publishAt` и создаёт
ревизию сразу, а публичный указатель переключает лениво — при первом чтении
после срока, без таймеров и фонового процесса. Это выдерживает рестарт:
расписание хранится в SQLite. В контракте панели есть необязательная команда
`cancelSchedule`: если она объявлена, консоль показывает «Отменить расписание».
Отмена оставляет ревизию в истории, но не публикует её.

## Сессии, CSRF и аудит

- Сессия — случайный 256-битный токен в cookie `angarika_admin_session`;
  в SQLite хранится только SHA-256 токена, CSRF-токен и срок. Выход удаляет
  запись сразу, поэтому старая cookie перестаёт работать без ожидания TTL.
- Вход проверяет `Origin` по точному списку `allowedOrigins` (без пути) и
  ограничивается по IP в памяти процесса. При превышении — `429 rate_limited`
  с `Retry-After`; успешный вход очищает счётчик.
- Все небезопасные методы (`POST`/`DELETE` и будущие `PUT`/`PATCH`) требуют
  разрешённый `Origin`; мутации дополнительно сверяют `x-csrf-token` на
  стороне сервера.
- SQLite-таблицы `_angarika_admin_sessions` и `_angarika_admin_audit` живут в
  `databasePath` (по умолчанию `:memory:`). Аудит пишется для каждой
  мутирующей команды: успех и отказ по capability, CSRF, валидации, конфликту
  или internal error. Поля: `at`, `actorId`, `actorUsername?`, `commandId`,
  `requestId`, `result`, `errorCode?`, `details?`. Логин пишется в событие,
  поэтому журнал читается и после удаления учётки; для анонимных попыток
  (неудачный вход) `actorUsername` отсутствует. Схема БД v6 добавляет колонку
  аддитивно. `await admin.listAudit({ limit?, before? })`
  отдаёт новые записи первыми (limit 1–100, по умолчанию 50), поддерживает
  фильтры `result`/`commandId`; журнал доступен как `AdminResource` `audit`.
- `createAdminFeature()` владеет только lifecycle/маршрутами; `admin.close()`
  вызывает хост. Health фичи — `ok`/`unavailable` по lifecycle и состоянию БД.

Схема БД версионируется через `PRAGMA user_version` и обновляется аддитивно:
версия 2 добавляет сессиям `id`, `ip`, `user_agent` и переносит хеш пароля в
SQLite, при этом ранее выданные сессии остаются рабочими.

## Пароль и управление сессиями

`registerSecurityAdmin(admin, { title?, description?, order? })` из
`@angarika/admin/feature` добавляет панель `security` и четыре команды:

| Команда                     | Тип             | Поведение                                                                                                               |
| --------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `security.sessions`         | read            | активные сессии: `id`, срок, IP, User-Agent, признак текущей                                                            |
| `security.changePassword`   | мутация         | проверяет текущий пароль, требует длину `passwordPolicy.minLength`, пишет новый scrypt-хеш и завершает остальные сессии |
| `security.revokeSession`    | мутация         | удаляет одну сессию по публичному `id`                                                                                  |
| `security.logoutEverywhere` | мутация, danger | завершает все сессии, включая текущую                                                                                   |

Публичный `id` сессии — случайные 128 бит, а cookie-токен живёт только в
браузере: в SQLite хранится его SHA-256. Пароли, хеши и токены в аудит не
попадают — `auditDetails` пишет лишь число завершённых сессий.

`passwordPolicy: { minLength }` (по умолчанию 10) проверяется и в UI, и на
сервере; ответ — `validation_error` с путём `['newPassword']`.

## Двухфакторный вход

`registerSecurityAdmin` регистрирует и второй фактор:
`security.mfaStatus`, `security.mfaStart`, `security.mfaConfirm`,
`security.mfaDisable`. Секрет — TOTP по RFC 6238 (SHA-1, 30 секунд, 6 цифр,
окно ±1 шаг, 160 бит энтропии), совместим с Google Authenticator, Aegis,
1Password и другими приложениями.

Поток включения: `mfaStart` создаёт секрет и возвращает `otpauth://`-ссылку,
`mfaConfirm` проверяет текущий код и выдаёт 10 одноразовых резервных кодов
(показываются один раз). В SQLite хранится сам секрет TOTP и только SHA-256
резервных кодов; использованный код гасится.

Секрет можно хранить зашифрованным: `createAdmin({ totpSecretKey })` принимает
32 байта в base64/base64url или hex и хранит значение как
`enc:v1:<iv>:<tag>:<ciphertext>` (AES-256-GCM). Открытые секреты из старых баз
шифруются лениво при первом чтении; без ключа поведение прежнее. Если ключ
потерян или заменён, TOTP-код перестаёт проверяться, но вход по резервному
коду остаётся — 2FA можно выключить и подключить заново. Ключ не хранится в
SQLite, поэтому его нужно держать в env/секрет-хранилище и вместе с бэкапом.

При включённой 2FA `POST /api/session` не выдаёт cookie, а отвечает
`{ authenticated: false, mfaRequired: true, challengeToken, expiresAt }`.
Второй шаг — `POST /api/session/mfa` с `{ challengeToken, code }`: TOTP или
резервный код, после которого выдаётся обычная сессия. Челлендж живёт 5 минут,
допускает 5 попыток (плюс IP-лимит входа), после чего гасится. Схема БД v3
добавляет таблицы челленджей и резервных кодов аддитивно.

## Медиатека

Панель `kind: 'media'` описывает изображения приложения: список, загрузку и
удаление. Контракт задаёт только метаданные (`accept`, `maxBytes`, команды) и
DTO `AdminMediaItem`; где лежат файлы, решает приложение.

Загрузка идёт командой с base64-данными (`media.upload`), поэтому отдельный
multipart-парсер не нужен. Хост сам проверяет сигнатуру файла: тип из
`content-type` — лишь подсказка, а SVG/HTML и прочее исполняемое содержимое
нельзя принимать, иначе получится XSS на своём origin. Реализация для
`angarika.ru` — `docs-site/app/lib/site-media*.ts`: случайный id, файл
`<id>.<ext>`, метаданные в SQLite, публичный маршрут `/media/:id` с
иммутабельным кешем и `nosniff`.

Удаление помечено `danger`, поэтому консоль спрашивает подтверждение. Ссылки
из медиатеки подставляются в блок «Изображение» (`ui.image`): тип блока
принимает только `/media/<id>` (или абсолютный URL с этим путём), а `alt`
обязателен.

## Пользователи и роли

Схема v5 хранит пользователей в `_angarika_admin_users`: логин, хеш пароля,
роль, свой секрет TOTP и признак отключения. Владелец создаётся при первом
запуске из `passwordHash` (или переносится из прежней таблицы credentials).
Вход — `{ username, password }`; пустой логин означает `owner` для совместимости
со старой консолью.

Роли:

- `owner` — все объявленные возможности, включая `users.write` и `security.write`;
- `editor` — контент, секции и медиа (`*.read`/`*.write`), чтение настроек, аудита и системы;
- `viewer` — только чтение (`*.read`).

Возможности вычисляются на каждом запросе из роли и объявлений пакетов, поэтому
смена роли действует без перелогина. Отключение (`users.setDisabled`) сразу
удаляет сессии пользователя, а `#lookupSession` дополнительно проверяет
`disabled_at`. Последнего владельца нельзя разжаловать или отключить; свою роль
владелец может понизить только при наличии второго активного владельца.
Команды панели `kind: 'users'`:
`users.list/create/setRole/setDisabled/resetPassword`; сброс пароля другого
пользователя завершает его сессии.

Консоль не показывает write-контролы роли без мутирующих команд: панели
получают `readOnly`, поля и кнопки отключены, сверху — плашка «Только чтение».
Серверная проверка `#can` при этом остаётся главной.

`admin.assertCommandWiring()` вызывается хостом после всех регистраций: если
панель ссылается на незарегистрированную команду (опечатка, переименование,
забытая регистрация), старт падает, а не показывает молча неработающую кнопку.

## Хранение журнала аудита

В журнал попадают мутирующие команды, выгрузка журнала (`audit.export`,
`auditRead: true`) и события входа: `session.login`, `session.mfa`,
`session.logout` (успех и отказы, включая `rate_limited`). Пароли, секреты и
тексты не пишутся.

`auditRetention: { maxAgeDays, maxRows }` в `createAdmin` ограничивает журнал:
очистка выполняется на старте и раз в 50 записей, поэтому файл не растёт
бесконечно. Вручную — `await admin.pruneAudit({ olderThanDays?, maxRows? })`.

`registerAuditAdmin(admin)` добавляет к read-only ресурсу `audit` две команды:

- `audit.export` — выгрузка по фильтрам (`since`, `until`, `commandId`,
  `result`, `limit` до 5000), по возрастанию `id`; консоль скачивает JSON;
- `audit.prune` — очистка (`olderThanDays`, `maxRows`), `danger: true`,
  поэтому консоль спрашивает подтверждение перед вызовом.

## Резервная копия и восстановление

`admin.sqlite` и `settings.sqlite` — состояние, а не кэш: в них сессии, аудит,
хеш пароля, настройки сайта, черновики и ревизии контента.

```bash
# Online-копия через SQLite backup API (WAL не мешает)
sqlite3 /var/lib/angarika/admin.sqlite ".backup '/backup/admin-$(date +%F).sqlite'"
sqlite3 /var/lib/angarika/settings.sqlite ".backup '/backup/settings-$(date +%F).sqlite'"

# Восстановление: остановить сервис, заменить файлы, поднять снова
systemctl stop angarika-admin
install -o angarika -g angarika -m 600 /backup/admin-2026-12-24.sqlite /var/lib/angarika/admin.sqlite
systemctl start angarika-admin
curl -fsS http://127.0.0.1:3003/api/system   # health после восстановления
```

Проверка восстановления — не только `curl`, но и вход в консоль и одна
публикация в черновике: это подтверждает, что хеш пароля и таблицы контента
читаются. Пароль/секреты — только через окружение или secret provider; пароль
в исходниках и `.env` с открытым значением — антипаттерн.

## Архитектура runtime

`Admin` — тонкий фасад. Ответственности вынесены в сервисы:

- `AdminDeclarations` — команды, панели, ресурсы, capabilities и манифест;
- `AdminCommandExecutor` / `AdminResourceExecutor` — HTTP-выполнение команд и
  список ресурсов;
- `AdminAuthService` — вход, MFA-челлендж и выход;
- `AdminSecurityService` — смена пароля и управление 2FA;
- `AdminUserStore`, `AdminAuditStore`, `AdminSessionStore`, `AdminMfaStore` —
  доступ к данным.

Команды поддерживают `idempotency-key` и outbox через структурные порты,
совместимые с `@angarika/db` (memory/SQLite/PostgreSQL-адаптеры). В
`@angarika/db` также есть порты Session/Audit/User/Credential/Media и
`UnitOfWorkPort` с адаптерами для всех трёх хранилищ.

Публичный API `Admin` асинхронен: `listAudit`, `listSessions`, `revokeSession`,
`revokeAllSessions`, `listUsers`, `setUserRole`, `setUserDisabled`, `mfaStatus`,
`startMfaEnrollment`, `confirmMfaEnrollment`, `pruneAudit`, `exportAudit`, а
также `changePassword`, `createUser`, `resetUserPassword` и `disableMfa`
возвращают Promise. Обработчики `handleSession`, `handleLogin`, `handleMfa`,
`handleLogout`, `handleManifest`, `handleSystem`, `handleCommand` и
`handleResourceList` тоже async. Сервисы runtime принимают зависимости,
которые возвращают значение или Promise (`MaybePromise`), и `await`-ят их:
так подключаются будущие async-порты без немедленной замены хранилищ.

Встроенные SQLite-хранилища (`AdminUserStore`, `AdminAuditStore`,
`AdminSessionStore`, `AdminMfaStore`) синхронны, поэтому `createAdmin` и
`Admin.close()` остаются синхронными: bootstrap владельца и стартовая очистка
аудита выполняются в конструкторе. Готовность инициализации хранится в
`#ready` и ожидается каждым публичным методом — это нужно для внешних
асинхронных хранилищ.

### Внешнее хранилище

`AdminOptions.storage` принимает `AdminStoragePort` — набор портов
`users`/`sessions`/`audit`/`mfa`, структурно совместимый с адаптерами
`@angarika/db`. С ним `Admin` не открывает SQLite, а `close()` не закрывает
чужие соединения. Для составных операций есть `AdminOptions.transaction`
(`AdminTransactionPort`); без него используется SQLite `BEGIN IMMEDIATE`, а
для внешнего хранилища — прямая передача управления.

PostgreSQL-профиль подключается готовым адаптером:

```ts
import { createPostgresAdminStorage, createPostgresUnitOfWork } from '@angarika/postgres';
import { createAdmin } from '@angarika/admin/feature';

const storage = await createPostgresAdminStorage(pool, { prefix: 'angarika_admin' });
const admin = createAdmin({
  allowedOrigins: ['https://admin.example'],
  storage,
  transaction: createPostgresUnitOfWork({ pool, outbox, idempotency }),
});
```

`PostgresAdminStorage` держит пользователей, сессии, аудит, MFA-челленджи и
резервные коды; соединение принадлежит хосту, `close()` его не закрывает.
Профиль проверен на PGlite: вход, сессия, команды и аудит
(`packages/backend/postgres/src/admin-storage.test.ts`).

## Границы этапа

Сейчас есть контракт, серверная feature, сессии, команды, манифест, аудит с
пределами хранения и выгрузкой, смена пароля и управление сессиями, готовый
срез настроек, SPA-бандл `@angarika/console`, декларативные read-only
`AdminResource`, типизированный контентный слой, роли и несколько
пользователей, 2FA с резервными кодами, медиатека и автоматический бэкап
(`docs-site/scripts/backup.mjs`). Вне границ: SSO, Portal, загрузка стороннего
JS, универсальный CRUD и редактирование документации в БД. См.
[console.md](console.md),
[settings.md](settings.md),
[admin-and-portal.md](design/admin-and-portal.md) и
[adoption-ladder.md](design/adoption-ladder.md).
