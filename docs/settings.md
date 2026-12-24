# Runtime-настройки: `@angarika/settings`

Типизированные несекретные настройки, которые читает доменный код и меняет
админка/CLI без деплоя. Пакет автономен: не импортирует ядро, React и
`@angarika/admin`; контракт схемы — Standard Schema V1.

```ts
import { z } from 'zod';
import { createSettings, createSqliteSettingsStore, defineSettings } from '@angarika/settings';

const site = defineSettings({
  siteTitle: {
    schema: z.string().trim().min(1).max(80),
    default: 'Angarika',
    label: 'Название сайта',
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

const title = await settings.get('siteTitle');
const snapshot = await settings.read(); // { values, version, updatedAt }
const updated = await settings.update(
  { siteTitle: 'Новый заголовок' },
  { expectedVersion: snapshot.version },
);
```

## Контракт

`defineSettings(definition)` принимает объект ключ → описание:

- `schema` — Standard Schema (sync или async), реальный источник валидации;
- `default` — значение по умолчанию, должно быть JSON-совместимым;
- `label`, `description` — подписи для UI, не влияют на валидацию;
- `kind` — подсказка поля (`text`, `textarea`, `number`, `boolean`, `json`);
  по умолчанию выводится из `default`;
- `required` — подсказка UI, по умолчанию `true`.

Ключ начинается с латинской буквы и состоит из букв, цифр, `_` и `-`.
Значения — только JSON: строки, конечные числа, boolean, `null`, массивы и
плоские объекты. Функции, `Date`, `undefined`, `NaN` и циклы отклоняются до
записи ошибкой `SettingsValidationError` с путём поля.

## Версии и хранение

`createSettings({ definition, store, namespace? })` возвращает `Settings`:

- `read()` — `{ values, version, updatedAt }`; отсутствующая запись — версия
  `0`, время `null`, значения из `default`;
- `get(key)` — одно типизированное значение;
- `update(patch, { expectedVersion, at? })` — валидирует переданные ключи,
  проверяет версию, атомарно сохраняет и возвращает `{ values, version,
updatedAt, changedKeys }`;
- `describe()` — метаданные полей для UI без раскрытия функций схемы.

В БД хранятся **только переопределения**, а не все значения. Поэтому
изменение `default` в коде применяется к незатронутым ключам. В `values`
попадает результат преобразования схемы; в хранилище — исходный прошедший
проверку вход, чтобы неидемпотентный `transform` не применялся повторно при
каждом чтении.

`namespace` (по умолчанию `default`) изолирует несколько наборов настроек в
одном адаптере.

## Ошибки

| Ошибка                    | Когда                                   | Поля                                                |
| ------------------------- | --------------------------------------- | --------------------------------------------------- |
| `SettingsValidationError` | вход или сохранённое значение невалидно | `issues: [{ path: (string \| number)[], message }]` |
| `SettingsConflictError`   | версия в хранилище не совпала           | `expectedVersion`, `currentVersion`                 |

Тексты ошибок не содержат исходных значений. `path` у `update` начинается с
ключа настройки (`['siteTitle', ...]`), у `read` — так же для повреждённых или
устаревших данных.

## Адаптеры

`SettingsStore` — порт хранения: `read(namespace)` возвращает запись, а
`compareAndSet(namespace, { expectedVersion, values, updatedAt })` атомарно
меняет её только при совпадении версии. При расхождении `compareAndSet`
возвращает текущую версию, а `update` бросает `SettingsConflictError`.

- `createSqliteSettingsStore({ path?, busyTimeoutMs? })` — `node:sqlite`
  (Node 24+), WAL, таблица `_angarika_settings`, `BEGIN IMMEDIATE` на запись.
  По умолчанию `:memory:`; для production — путь на постоянном томе и
  резервное копирование. Закрывайте `store.close()` при остановке.
- `createMemorySettingsStore()` — для тестов и встраиваемых сценариев.

## Приоритет и секреты

Пакет реализует слой «значения по умолчанию → сохранённые runtime-настройки».
Env/CLI override и их приоритет — композиция приложения поверх `settings.get()`;
пакет не читает окружение сам. Секреты (токены, платёжные ключи, пароли) в
настройки не записываются: они остаются в env/secret provider.

## Границы

Нет UI, HTTP-маршрутов, сессий и аудита — это `@angarika/admin`, а готовая
консоль — `@angarika/console`. Нет
универсального CRUD, редактирования произвольных таблиц, автоматических
миграций схемы значений и UI-редактора JSON-полей. См.
[admin.md](admin.md) и [admin-and-portal.md](design/admin-and-portal.md).
