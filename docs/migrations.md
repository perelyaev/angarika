# Миграции и сиды

`@angarika/migrations` — SQL-миграции с явными контрактами: строгий порядок,
SHA-256 checksum, транзакция на миграцию, dry-run и откат по шагам. Пакет без
runtime-зависимостей: файлы читает загрузчик, SQL исполняет драйвер БД за
портом. SQLite-драйвер живёт в `@angarika/storage-sqlite`.

```bash
npm i @angarika/migrations @angarika/storage-sqlite
```

## Файлы

```text
migrations/
  001_users.up.sql
  001_users.down.sql
  002_posts.up.sql
  002_posts.down.sql
seeds/
  001_dev_users.sql
```

- Миграция — пара `<id>.up.sql` / `<id>.down.sql`; `<id>` — имя без суффикса.
- Порядок — лексикографический по `<id>`; используйте числовой префикс
  `001_`, `002_`, `010_`. «Через одну» применить нельзя.
- `down` необязателен: без него rollback этой миграции — ошибка
  `MissingDownMigrationError`, и вся серия остаётся нетронутой (план
  проверяется до первого SQL).
- Сиды — `<name>.sql`: выполняются по порядку, каждый в своей транзакции, и
  не отслеживаются таблицей истории. Идемпотентность (`INSERT OR IGNORE`,
  `ON CONFLICT DO NOTHING`) — ответственность SQL.
- Имена валидируются: буквы, цифры, `.`, `_`, `-`; запрещены `..`, имена с
  точки и разделители пути. Симлинки наружу каталога отклоняются.

## Состояние

Таблица `_angarika_migrations` создаётся драйвером:

| Колонка        | Тип     | Смысл                          |
| -------------- | ------- | ------------------------------ |
| `id`           | TEXT PK | идентификатор миграции         |
| `checksum`     | TEXT    | SHA-256 `up`                   |
| `applied_at`   | TEXT    | ISO 8601 UTC, момент коммита   |
| `execution_ms` | INTEGER | длительность SQL               |

Checksum считается по `up`; перед хешированием CRLF нормализуется в LF, чтобы
Windows-checkout и POSIX давали одинаковый хеш. Изменение применённого файла
даёт `ChecksumMismatchError`: применённые миграции неизменяемы, исправление —
новая миграция. `down` в checksum не входит: добавить откат к уже применённой
миграции — законная эволюция.

Применённые миграции обязаны быть **префиксом** отсортированного списка файлов.
Применить `003`, не применив `002`, или удалить файл применённой миграции
нельзя — `MigrationOrderError` (иначе история и схема расходятся молча).

## CLI

```bash
angarika db:migrate            # применить всё ожидающее (идемпотентно)
angarika db:migrate --dry-run  # план без записи
angarika db:status             # applied/pending по файлам
angarika db:status --json      # машинный отчёт
angarika db:rollback --steps 2 # откатить две последние
angarika db:seed               # выполнить seeds/*.sql
```

Настройки — `database` в `angarika.config.ts` или env-переменные
(`ANGARIKA_DATABASE_DRIVER`, `ANGARIKA_DATABASE_FILENAME`,
`ANGARIKA_MIGRATIONS_DIR`, `ANGARIKA_SEEDS_DIR`). Подробности, коды выхода и
формат отчётов — в [`cli.md`](cli.md#dbmigrate--dbstatus--dbrollback--dbseed).

`db:status` и `--dry-run` открывают БД только для чтения и не создают файл:
проверка состояния не должна менять проект.

## Программный API

```ts
import { MigrationRunner, discoverMigrations, discoverSeeds } from '@angarika/migrations';
import { createSqliteMigrationStore } from '@angarika/storage-sqlite';

const store = createSqliteMigrationStore({ path: './data/app.sqlite' });
const runner = new MigrationRunner({
  store,
  migrations: await discoverMigrations('./migrations'),
  seeds: await discoverSeeds('./seeds'),
});

await runner.migrate(); // MigrateResult: applied/skipped/pending
await runner.status(); // MigrationStatus: applied+pending по файлам
await runner.rollback({ steps: 1 });
await runner.seed();

store.close();
```

Порт `MigrationStore` (`setup`, `applied`, `transaction`) и
`MigrationDriver` (`exec`, `record`, `remove`) описаны в
`packages/backend/migrations/src/types.ts`. `record`/`remove` выполняются в той
же транзакции, что и SQL, поэтому падение миграции не оставляет
«применённую» запись без изменений.

Ошибки несут машинный `code`: `duplicate_migration`, `checksum_mismatch`,
`missing_down`, `migration_order`, `migration_name`, `migration_file`,
`migration_execution`, `seed_execution`.

## Границы MVP

- Один драйвер — SQLite; порт позволяет добавить другой адаптер без изменения
  раннера и CLI.
- Нет автоматического создания миграций из схемы и нет `--to <id>`.
- Сиды не версионируются: повторный запуск выполняет SQL снова.
- `down` не проверяется checksum'ом (см. выше).
