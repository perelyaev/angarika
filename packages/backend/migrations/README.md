# @angarika/migrations

SQL-миграции и сиды с явными контрактами: строгий порядок, SHA-256 checksum,
транзакция на миграцию, dry-run и откат по шагам.

Пакет без runtime-зависимостей: определения читаются из файлов, SQL исполняет
адаптер БД за портом `MigrationStore`. SQLite-драйвер живёт в
`@angarika/storage-sqlite` (`createSqliteMigrationStore`).

## Установка

```bash
npm i @angarika/migrations
```

## Файлы

```text
migrations/
  001_users.up.sql
  001_users.down.sql
  002_posts.up.sql
  002_posts.down.sql
seeds/
  dev_users.sql
```

- Имя миграции — `<id>.up.sql` / `<id>.down.sql`; `<id>` — имя без суффикса.
- Строгий порядок — лексикографический по `<id>`: используйте числовой
  префикс `001_`, `002_`, `010_`.
- `down` необязателен; без него rollback этой миграции — ошибка
  `MissingDownMigrationError` (и ни одна миграция серии не откатится).
- Сиды — `seeds/*.sql`, выполняются по порядку и не отслеживаются в таблице:
  идемпотентность (`INSERT OR IGNORE` и т.п.) — ответственность SQL.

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

await runner.migrate(); // применить всё ожидающее (идемпотентно)
await runner.status(); // applied/pending по каждому файлу
await runner.rollback({ steps: 1 }); // откатить последнюю
await runner.seed(); // выполнить сиды
```

- **Checksum** — SHA-256 содержимого `up`; переводы строк нормализуются, чтобы
  CRLF и LF давали одинаковый хеш. Изменение применённого файла —
  `ChecksumMismatchError`.
- **Транзакция на миграцию**: SQL и запись в `_angarika_migrations` коммитятся
  вместе. Падение SQL откатывает и изменения, и запись.
- **Строгий порядок**: применённые миграции обязаны быть префиксом
  отсортированных файлов. Применить «через одну» или удалить применённый файл
  нельзя — `MigrationOrderError`.
- **Порт** `MigrationStore` (`setup`, `applied`, `transaction`) и
  `MigrationDriver` (`exec`, `record`, `remove`) описаны в
  `src/types.ts`; SQLite-реализация — `SqliteMigrationStore`.

## CLI

`@angarika/cli` даёт `db:migrate`, `db:status`, `db:rollback --steps N`,
`db:seed` с `--dry-run`/`--json`. Конфиг:

```ts
// angarika.config.ts
export default defineConfig({
  app: './src/app.ts',
  database: {
    driver: 'sqlite',
    filename: './data/app.sqlite',
    migrations: 'migrations',
    seeds: 'seeds',
  },
});
```

Подробности: [`docs/cli.md`](../../../docs/cli.md) и
[`docs/migrations.md`](../../../docs/migrations.md).

Docs: https://angarika.ru · MIT © Angarika contributors
