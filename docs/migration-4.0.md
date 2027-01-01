# Переход на Angarika 4.0

**Коротко:** 4.0 поднимает минимальную версию React до 19 для фронтенд-пакетов.
Публичный API компонентов и рендера не удалён — миграция сводится к обновлению
`react`/`react-dom` и lockfile.

## Что изменилось

| Пакет              | Peer-зависимость до             | После      |
| ------------------ | ------------------------------- | ---------- |
| `@angarika/ui`     | `react >=18.2 <20`              | `>=19 <20` |
| `@angarika/react`  | `react >=18.2 <20`              | `>=19 <20` |
| `@angarika/render` | `react`, `react-dom >=18.2 <20` | `>=19 <20` |
| `@angarika/blocks` | `react >=18.2 <20`              | `>=19 <20` |

`@angarika/admin` тоже меняется в 4.x — см. раздел «Admin: async API и
внешнее хранилище» ниже. Остальные пакеты (`core`, `node`, `console`, `cli`, …)
не требуют изменений.

## Почему

- Streaming SSR в `@angarika/render` уже требует React 19 и
  `react-dom/server` 19; держать peer `>=18.2` означало разрешать заведомо
  нерабочую комбинацию.
- React 19 используется в тестах и примерах монорепы; одна поддерживаемая
  версия упрощает матрицу совместимости.
- В 4.0 нет удаления API: это релиз про базу, а не про ломку компонентов.

## Как обновиться

1. Обновите React в приложении:

   ```bash
   npm i react@^19 react-dom@^19
   npm i -D @types/react@^19 @types/react-dom@^19
   ```

2. Обновите пакеты Angarika:

   ```bash
   npm i @angarika/ui@^4 @angarika/react@^4 @angarika/render@^4 @angarika/blocks@^4
   ```

3. Пересоздайте lockfile и проверьте, что нет второго React:

   ```bash
   npm ls react react-dom
   ```

   В выводе должна быть одна версия React 19. Дубли React 18/19 ломают хуки и
   контекст.

4. Если используете streaming:

   ```ts
   createPageHandler({ streaming: true });
   ```

   Убедитесь, что в проекте `react-dom/server` версии 19.

5. Прогоните тесты приложения. Если есть собственные копии UI-компонентов
   (`angarika add ui`), обновите их командой `angarika add ui --force` или
   сравните с `@angarika/ui@4`.

## Admin: async API и внешнее хранилище

`@angarika/admin` меняется в двух шагах: 4.0 переводит публичный API на
Promise, 4.1 выносит SQLite-хранилище в `@angarika/sqlite`.

### Публичный API стал асинхронным (4.0)

Методы, которые раньше возвращали значение, теперь возвращают Promise:
`listAudit`, `listSessions`, `revokeSession`, `revokeAllSessions`,
`listUsers`, `setUserRole`, `setUserDisabled`, `mfaStatus`,
`startMfaEnrollment`, `confirmMfaEnrollment`, `pruneAudit`, `exportAudit`.
Обработчики `handleSession`, `handleManifest`, `handleSystem` и `handleLogout`
тоже async. Семантика, ошибки и типы результатов не изменились — нужен
`await`:

```ts
// было
const users = admin.listUsers();
// стало
const users = await admin.listUsers();
```

`createAdmin` и `Admin.close()` остались синхронными.

### SQLite-хранилище переехало в `@angarika/sqlite` (4.1)

`@angarika/admin` больше не импортирует `node:sqlite` и не держит собственную
схему: `SqliteAdminStorage`, `createSqliteAdminStorage`, `openAdminDatabase` и
`ADMIN_SCHEMA_VERSION` живут в `@angarika/sqlite`. Схема и миграции
`user_version` (v1→v6) не менялись — существующие базы открываются как раньше.

`@angarika/sqlite` — необязательный peer admin. Если он установлен,
`createAdmin({ databasePath })` работает без изменений в коде приложения.
Если пакета нет, передайте хранилище явно:

```ts
import { createAdmin } from '@angarika/admin/feature';
import { createSqliteAdminStorage } from '@angarika/sqlite';

const admin = createAdmin({
  allowedOrigins: ['https://admin.example'],
  passwordHash,
  sqliteStorage: createSqliteAdminStorage,
  databasePath: './data/admin.sqlite',
});
```

Для PostgreSQL используйте `createPostgresAdminStorage` из
`@angarika/postgres` через `AdminOptions.storage` — см. `docs/admin.md`.

## Что осталось на 4.x

- RSC и Server Actions;
- клиентская навигация и формы;
- дальнейшая чистка устаревших опций.

Они не блокируют переход на 4.0.

## Совместимость

| Angarika | React | Node |
| -------- | ----- | ---- |
| 4.0      | 19.x  | >=24 |
| 3.x      | 18.2+ | >=24 |
