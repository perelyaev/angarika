# @angarika/admin

Серверная и договорная основа Admin API Angarika: браузерный контракт без
`node:*`, серверная фича с сессиями владельца, capabilities, объявленными
командами, манифестом и аудитом. UI-пакет и доменные `AdminResource` — следующие
кирпичи; здесь уже есть полный вертикальный срез для настроек.

```bash
pnpm add @angarika/admin @angarika/settings @angarika/core
```

Пакет назван одним словом по ADR 0009: корень `@angarika/admin` —
браузерно-безопасный контракт, а серверный код и `node:sqlite` живут в
подпути `@angarika/admin/feature`. Нужен Node.js 24+.

## Быстрый старт

```ts
import { createApp } from '@angarika/core';
import {
  createAdmin,
  createAdminFeature,
  hashAdminPassword,
  registerSettingsAdmin,
} from '@angarika/admin/feature';
import { createSettings, createSqliteSettingsStore, defineSettings } from '@angarika/settings';
import { z } from 'zod';

// Один раз офлайн/в консоли: в конфигурации хранится только хеш.
const passwordHash = process.env.ADMIN_PASSWORD_HASH!;

const site = createSettings({
  definition: defineSettings({
    siteTitle: { schema: z.string().min(1).max(80), default: 'Angarika', label: 'Название' },
  }),
  store: createSqliteSettingsStore({ path: '/var/lib/angarika/settings.sqlite' }),
});

const admin = createAdmin({
  passwordHash,
  allowedOrigins: ['https://admin.angarika.ru'],
  databasePath: '/var/lib/angarika/admin.sqlite',
  app: { name: 'angarika.ru', version: '3.1.0', buildTime: '2026-12-23T10:00:00.000Z' },
});

registerSettingsAdmin(admin, site, { title: 'Настройки сайта' });
const app = createApp().mount(createAdminFeature(), { admin });

// На shutdown хоста: admin.close()
```

Публичные методы `Admin` асинхронны: `listAudit`, `listSessions`,
`revokeSession`, `revokeAllSessions`, `listUsers`, `setUserRole`,
`setUserDisabled`, `mfaStatus`, `startMfaEnrollment`, `confirmMfaEnrollment`,
`pruneAudit`, `exportAudit`, а также `changePassword`, `createUser`,
`resetUserPassword` и `disableMfa` возвращают Promise — их нужно `await`-ить.
Ошибки приходят rejection'ом с прежними типами и кодами. `createAdmin` и
`admin.close()` остаются синхронными.

```ts
const page = await admin.listAudit({ limit: 50 });
const users = await admin.listUsers();
```

`hashAdminPassword(password)` — scrypt с случайной солью; `verifyAdminPassword`
используется сервером. Пароля по умолчанию нет: `createAdmin` отвергает
`passwordHash` чужого формата. `ownerId`, TTL сессии, лимит попыток входа,
`capabilities` и `now` настраиваются опциями.

`passwordHash` нужен только для первого запуска: он сохраняется в SQLite
(`_angarika_admin_users`), а дальше пароль меняется из консоли. Повторный
старт без env-переменной использует хеш из базы — секрет не обязан жить в
окружении постоянно.

## Маршруты

Все ответы `/api/*`, включая 404/405, — JSON с `apiVersion`. Успех:

```json
{ "ok": true, "apiVersion": 1, "data": {} }
```

Ошибка:

```json
{
  "ok": false,
  "apiVersion": 1,
  "error": {
    "code": "validation_error",
    "message": "Проверьте поля",
    "issues": [],
    "requestId": "..."
  }
}
```

Стектрейсы и внутренние сообщения в JSON не попадают; `requestId` совпадает с
`x-request-id`.

| Маршрут                        | Назначение                                                     |
| ------------------------------ | -------------------------------------------------------------- |
| `GET /api/session`             | Текущая сессия, актор с capabilities и CSRF-токен              |
| `POST /api/session`            | Вход владельца по паролю; `Set-Cookie` с HttpOnly-сессией      |
| `DELETE /api/session`          | Выход и немедленный отзыв сессии                               |
| `GET /api/manifest`            | Навигация, декларативные панели и доступные команды            |
| `POST /api/commands/:id`       | Выполнение объявленной команды (read-команды тоже здесь)       |
| `POST /api/resources/:id/list` | Страница read-only `AdminResource`: cursor, limit, filters     |
| `GET /api/system`              | Версия admin/app, health, время сборки, старт и uptime         |
| остальные `/api/*`             | JSON `not_found` или `method_not_allowed`, не SPA `index.html` |

## Команды

Команда — единственный способ добавить мутацию: id, заголовок, capability,
Standard Schema входа и вызов доменного сервиса.

```ts
import { defineAdminCommand, AdminCommandError, type AdminCommandContext } from '@angarika/admin';

admin.registerCommand(
  defineAdminCommand({
    id: 'notes.add',
    title: 'Добавить заметку',
    capability: 'notes.write',
    input: z.object({ text: z.string().min(1) }),
    async run(input, ctx: AdminCommandContext) {
      const note = await notes.add(input.text, { actor: ctx.actor.id });
      return { id: note.id };
    },
    auditDetails: () => ({ fields: ['text'] }),
  }),
);
```

- `mutates` по умолчанию `true`: нужны сессия, разрешённый `Origin`, заголовок
  `x-csrf-token` и capability. Явное `mutates: false` — read-команда без CSRF
  и без записи в аудит.
- `capability` проверяется на сервере на каждой команде; скрытие в манифесте —
  только удобство UI. У владельца по умолчанию все объявленные capability; для
  будущих акторов можно передать явный список или `*`.
- Доменная ошибка — `throw new AdminCommandError('conflict', '…', { issues? })`.
  Коды: `validation_error`, `invalid_input`, `conflict`, `forbidden`,
  `not_found`, `command_failed`. Неизвестное исключение превращается в
  `internal_error` без утечки текста.
- `auditDetails(output)` возвращает только метаданные (ключи, версию,
  результат). Исходный ввод, значения настроек, пароли и токены туда передавать
  нельзя.

## Настройки и декларативный манифест

`registerSettingsAdmin(admin, settings, options)` регистрирует `settings.read`
и `settings.update`, а также панель `kind: 'settings'` с `readCommand`,
`command`, полями, подписями, типами и значениями по умолчанию. UI строит
форму по манифесту, читает значения через `readCommand` и вызывает команду
обновления; сервер сам валидирует значения и возвращает ошибки путями
`values.<ключ>`, конфликт версии — `409 conflict`. Аудит успешного изменения
содержит только `changedKeys` и `version`.

`GET /api/manifest` отдаёт только доступные актору панели и команды; панель
`system` с capability `system.read` встроена. Стандартные capability
настроек: `settings.read` / `settings.write` (можно переопределить в опциях
`registerSettingsAdmin`).

## AdminResource и журнал аудита

`defineAdminResource({ id, title, readCapability, fields, filters?, list: { input, run } })`
описывает read-only список: `fields` — только метаданные колонок (`text`, `code`,
`datetime`, `badge`, `boolean`, `number`, `json`), `filters` — разрешённые
фильтры (`text`/`select` с options), `list.input` — Standard Schema запроса
`{ cursor?, limit?, filters? }`, `list.run(query, ctx)` возвращает
`{ items, nextCursor? }` с публичными DTO. `admin.registerResource(resource, {
order?, title?, description? })` добавляет ресурс и resource-панель в манифест.
Список вызывается через `POST /api/resources/:id/list`; это чтение: нужны
сессия, разрешённый `Origin` и `readCapability`, но не CSRF. Неизвестный курсор
или слишком большой `limit` отклоняются схемой ресурса с `validation_error`.

Встроенный журнал включается одной строкой:

```ts
import { registerAuditAdmin } from '@angarika/admin/feature';
registerAuditAdmin(admin); // capability audit.read, панель kind: 'resource'
```

Ресурс `audit` отдаёт колонки `at`, `actorId`, `commandId`, `result` (badge
`успех`/`ошибка`), `errorCode`, `requestId`, `details` и фильтры `result` +
`commandId`. `await admin.listAudit({ limit, before, result?, commandId? })` —
низкоуровневый доступ для тестов и будущих экранов. Секреты и значения
настроек в DTO не попадают.

## Безопасность и хранение

- **Пароль** — только scrypt-хеш; пароля по умолчанию и открытого пароля в
  конфигурации нет. Вход ограничен по IP: по умолчанию 10 неудач за 15 минут,
  ответ `429` с `Retry-After`.
- **Сессия** — случайный токен в `HttpOnly; Secure; SameSite=Strict` cookie,
  в SQLite хранится только SHA-256 токена. TTL по умолчанию 12 часов, выход
  удаляет запись сразу. `secureCookies: false` — только для осознанного
  loopback-dev.
- **Origin и CSRF** — `allowedOrigins` обязателен; все небезопасные методы
  проверяют `Origin`. Мутирующие команды и выход требуют `x-csrf-token`,
  выданный в сессии. Read-команды не меняют состояние.
- **Аудит** — каждая успешная и неуспешная мутирующая команда (включая отказ
  по capability, CSRF, валидации, конфликт и internal error) пишет актора,
  команду, время, requestId, результат и разрешённые метаданные. Журнал читается
  через `AdminResource` `audit` (HTTP-таблица в консоли) или
  `await admin.listAudit(...)`.
- **Хранилище** — SQLite-таблицы `_angarika_admin_sessions`,
  `_angarika_admin_audit`, `_angarika_admin_users` в `databasePath`; по
  умолчанию `:memory:` (только для тестов). Схема версионируется через
  `PRAGMA user_version` и обновляется аддитивно. Для production задайте путь на
  постоянном томе и включите файл в резервные копии. `close()` закрывает БД;
  фича `createAdminFeature()` не закрывает runtime, им владеет хост.

## Пароль и сессии

`registerSecurityAdmin(admin, options)` добавляет панель `security` и команды
`security.sessions`, `security.changePassword`, `security.revokeSession`,
`security.logoutEverywhere` (последняя — `danger: true`).

```ts
import { registerSecurityAdmin } from '@angarika/admin/feature';

registerSecurityAdmin(admin); // панель «Безопасность» и четыре команды
```

- пароль меняется по текущему паролю, минимум задаётся
  `createAdmin({ passwordPolicy: { minLength: 10 } })` (по умолчанию 10);
- смена пароля завершает остальные сессии и оставляет текущую, а
  `logoutEverywhere` завершает все;
- у сессии есть публичный `id` (128 бит), поэтому её можно отозвать, не зная
  cookie-токен; в базе по-прежнему только SHA-256 токена;
- в аудит попадает только число завершённых сессий.

## Медиатека

Панель `kind: 'media'` и команды `media.list` / `media.upload` / `media.delete`
описывают изображения приложения. Контракт не знает, где лежат файлы: хост
принимает base64, сам проверяет сигнатуру (PNG/JPEG/WebP/GIF), хранит файл и
отдаёт публичный URL. SVG и HTML отклоняются — иначе на своём origin появится
XSS. Пример реализации — `docs-site/app/lib/site-media*.ts`.

## Пользователи и роли

`registerUsersAdmin` добавляет панель `users` и команды `users.list`,
`users.create`, `users.setRole`, `users.setDisabled`, `users.resetPassword`.
Роли: `owner` (все возможности), `editor` (контент/секции/медиа), `viewer`
(чтение). Возможности пересчитываются из роли на каждом запросе, поэтому смена
роли применяется без перелогина. Отключение сразу гасит сессии; последнего
владельца нельзя разжаловать или отключить. Схема БД — v4, вход принимает
`{ username, password }` (`owner` по умолчанию).

## Двухфакторный вход

`registerSecurityAdmin` включает и второй фактор: `security.mfaStatus`,
`security.mfaStart`, `security.mfaConfirm`, `security.mfaDisable`. Секрет —
TOTP по RFC 6238 (SHA-1, 30 секунд, 6 цифр) без внешних зависимостей; вход
становится двухшаговым: `POST /api/session` возвращает челлендж,
`POST /api/session/mfa` с кодом выдаёт сессию. Резервные коды одноразовые и
хранятся только как SHA-256. Схема БД доезжает до v5 аддитивно; в v5 добавлен
`totp_last_used_step` — защита от повторного использования TOTP-кода.
С `createAdmin({ totpSecretKey })` (32 байта в base64/base64url или hex) секрет
хранится как `enc:v1:…` (AES-256-GCM); открытые секреты старых баз шифруются
при первом чтении. Без ключа секреты лежат открытым текстом, как раньше.

## Хранение аудита

`createAdmin({ auditRetention: { maxAgeDays, maxRows } })` ограничивает журнал:
очистка идёт на старте и раз в 50 записей; вручную —
`await admin.pruneAudit()`.
`registerAuditAdmin(admin)` добавляет `audit.export` (фильтры `since`,
`until`, `commandId`, `result`, `actorUsername`, `limit` до 5000) и `audit.prune`
(`danger: true`). Панель ресурса получает `exportCommand`/`pruneCommand`,
поэтому консоль показывает «Скачать JSON» и «Удалить старые».
В каждом событии хранится и `actorUsername` — логин на момент записи, поэтому
журнал остаётся читаемым после удаления пользователя (схема БД v6).

## Границы

Пока без SSO, Portal, загрузки произвольного JS и
универсального CRUD. SPA-бандл вынесен в `@angarika/console` — он строится по
манифесту и подключается через `serveStatic({ root: CONSOLE_ASSETS_DIR, spa:
true })`. Универсальный CRUD, мутирующие resource-действия и сторонние
UI-плагины — следующие этапы. Публичная стабильность контракта для сторонних
модулей пока не обещается.
