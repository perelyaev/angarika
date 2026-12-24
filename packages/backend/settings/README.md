# @angarika/settings

Типизированные runtime-настройки приложения: Standard Schema, значения по
умолчанию, версии и адаптеры хранения. Пакет не зависит от ядра, React и
админки — доменный код читает настройки через него, а менять их может любой
клиент (локальная консоль, CLI, тесты).

```bash
pnpm add @angarika/settings
```

Нужен Node.js 24+: SQLite-адаптер использует встроенный `node:sqlite`.

## Быстрый старт

```ts
import { z } from 'zod';
import { createSettings, createSqliteSettingsStore, defineSettings } from '@angarika/settings';

const site = defineSettings({
  siteTitle: {
    schema: z.string().trim().min(1).max(80),
    default: 'Angarika',
    label: 'Название сайта',
    description: 'Видно в шапке и title',
  },
  announcement: {
    schema: z.string().max(200),
    default: '',
    label: 'Объявление',
    kind: 'textarea',
    required: false,
  },
});

const store = createSqliteSettingsStore({ path: './data/settings.sqlite' });
const settings = createSettings({ definition: site, store });

// Публичный код ничего не знает об админке:
const title = await settings.get('siteTitle');

// Изменение с оптимистической блокировкой по версии:
const current = await settings.read();
const updated = await settings.update(
  { siteTitle: 'Новый заголовок' },
  { expectedVersion: current.version },
);
console.log(updated.version, updated.changedKeys);
```

Любая схема, реализующая Standard Schema V1 (zod, valibot, arktype,
собственная), подходит без адаптера. Схемы могут быть асинхронными.

## Модель

- **Определения** объявляются кодом: ключ, `schema`, `default`, подписи и
  подсказка типа поля для UI. Ключи вида `siteTitle`; значения должны быть
  JSON-совместимыми.
- **Значения по умолчанию** в БД не пишутся. Хранятся только
  переопределения, поэтому правка `default` в коде применяется к
  незатронутым ключам. `version` — номер ревизии пространства имён,
  `updatedAt` — время последнего изменения или `null`.
- **Чтение** `read()` возвращает `{ values, version, updatedAt }`;
  `get(key)` — одно значение. Сохранённые данные проверяются схемой при
  чтении, а ошибка содержит путь и сообщение, но не исходное значение.
- **Запись** `update(patch, { expectedVersion, at? })` валидирует только
  переданные ключи, сверяет версию и атомарно пишет через CAS. При
  расхождении бросается `SettingsConflictError` с `expectedVersion` и
  `currentVersion`; чужая правка не перетирается. Результат содержит новые
  `values`, `version`, `updatedAt` и `changedKeys`.
- **Валидация** бросает `SettingsValidationError`: `issues` — массив
  `{ path: [key, ...], message }`. В БД пишется исходный прошедший проверку
  вход, а не результат преобразования схемы, поэтому неидемпотентный
  `transform` не применяется повторно при каждом чтении.
- **Namespace** изолирует наборы настроек в одном хранилище:
  `createSettings({ definition, store, namespace: 'billing' })`.

## Адаптеры

`SettingsStore` — порт хранения: `read(namespace)` и
`compareAndSet(namespace, update)`. В пакете два адаптера:

- `createSqliteSettingsStore({ path, busyTimeoutMs? })` — таблица
  `_angarika_settings`, WAL, `BEGIN IMMEDIATE` и CAS по версии. Подходит для
  нескольких процессов на одном файле; файл должен лежать на постоянном томе
  и попадать в резервные копии.
- `createMemorySettingsStore()` — для тестов и встраиваемых сценариев без
  файла БД.

Закрывайте SQLite-адаптер `store.close()` при остановке приложения.

## Что не входит

- секреты и платёжные ключи: они остаются в env/secret provider, а настройки
  хранят только несекретные значения;
- приоритет env/CLI — его композицию делает приложение поверх `get()`;
- UI, HTTP-маршруты, сессии и аудит — это `@angarika/admin`;
- универсальный CRUD, редактирование произвольных таблиц и трансформации
  между версиями схемы.
