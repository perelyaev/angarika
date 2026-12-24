# @angarika/console

Готовая локальная веб-консоль Angarika: статический React SPA, который работает
поверх [Admin API](../../backend/admin/README.md). Содержит только интерфейс — сессии,
валидация, права, настройки и аудит остаются на сервере.

```bash
pnpm add @angarika/console
```

В пакет уже входят собранные `app.js`, `app.css` и `index.html`: Node-сборщик и
React в приложении-хосте не нужны. Нужен Node.js 24+ только для импорта пути к
ассетам.

## Подключение

Консоль должна открываться на отдельном origin от публичного сайта — например,
`admin.angarika.ru`, без service worker и без публичной статики сайта.

```ts
import { createApp } from '@angarika/core';
import { serve, serveStatic } from '@angarika/node';
import { createAdmin, createAdminFeature } from '@angarika/admin/feature';
import { CONSOLE_ASSETS_DIR } from '@angarika/console';

const admin = createAdmin({
  passwordHash: process.env.ADMIN_PASSWORD_HASH!,
  allowedOrigins: ['https://admin.angarika.ru'],
  databasePath: '/var/lib/angarika/admin.sqlite',
  app: { name: 'angarika.ru', version: '3.1.0' },
});

const app = createApp().mount(createAdminFeature(), { admin });
// Маршруты /api/* фичи специфичнее wildcard и отвечают JSON, даже если файла нет.
app.get('/*', serveStatic({ root: CONSOLE_ASSETS_DIR, spa: true, cacheControl: 'no-cache' }));

serve(app, { port: 3003, host: '127.0.0.1' });
```

`CONSOLE_ASSETS_DIR` — абсолютный путь к каталогу со сборкой;
`CONSOLE_ASSET_FILES` перечисляет обязательные файлы (`index.html`, `app.js`,
`app.css`). Отдавать статику можно и напрямую через nginx с тем же fallback на
`index.html` для навигационных GET.

## Что умеет

- вход по логину и паролю, выход и автоматический возврат на форму входа при
  истечении сессии (`401 session_expired/unauthenticated`);
- навигация и заголовки строятся из `GET /api/manifest`, а не из
  захардкоженного списка;
- панель `settings` читает значения через `readCommand`, рисует поля по
  метаданным (`text`, `textarea`, `number`, `boolean`, `json`), сохраняет через
  `command` с `expectedVersion`, показывает ошибки полей `values.<ключ>` и
  предлагает перезагрузить значения при `409 conflict`;
- панель `system` показывает версии, health, время сборки, запуск и uptime
  без редактирования;
- панель `resource` рисует объявленные колонки и фильтры, поддерживает
  серверную cursor-пагинацию «Назад/Вперёд» и badge-значения; встроенный
  журнал аудита — пример такого ресурса;
- панель `content` показывает типизированный контент с черновиком, кнопками
  «Сохранить черновик», «Предпросмотр», «Опубликовать», историей ревизий и
  подтверждаемым откатом; несохранённые правки автоматически сохраняются перед
  предпросмотром/публикацией, а публикацию можно отложить на дату и отменить;
- панель `blocks` — простой редактор секций `PageDocument`: каталог блоков,
  поля по метаданным, добавление в конец, перестановка «Вверх»/«Вниз»,
  удаление, черновик, предпросмотр, публикация и откат ревизий без
  drag-and-drop;
- панель `security` — смена своего пароля и активные сессии (IP, браузер,
  срок): можно завершить одну сессию или выйти на всех устройствах;
- двухфакторный вход: подключение TOTP с показом секрета и резервных кодов,
  выключение по паролю и коду; после включения вход двухшаговый;
- панель `media` — превью изображений, загрузка файла с лимитом, копирование
  ссылки `/media/<id>` и удаление через подтверждение;
- кнопка «Страница целиком» (`pagePreviewCommand`) открывает цельный
  предпросмотр, когда панель объявляет соответствующую команду;
- вход по логину и паролю (`owner` по умолчанию) и панель `users` — создание
  пользователей с ролью, смена роли, отключение и сброс пароля;
- опасные команды (`danger: true` в манифесте) выполняются только после
  подтверждения, а отмена не отправляет запрос;
- ресурс с `exportCommand`/`pruneCommand` получает «Скачать JSON» и «Удалить
  старые»; очистка идёт через подтверждение;
- «Сравнить» у ревизии контента или секций показывает полевой/секционный diff
  с текущей опубликованной версией — что заменится при откате;
- CSRF-токен живёт только в памяти вкладки, cookie — `HttpOnly` на стороне
  браузера, `fetch` идёт с `credentials: 'same-origin'`;
- ошибки сети, несовместимая версия Admin API и неизвестный тип панели
  показываются понятным сообщением, а не белым экраном.

Маршрутизация — hash-адреса (`#/blocks`, `#/content`, `#/security`, `#/settings`, `#/audit`, `#/system`), поэтому SPA не требует
серверного роутера. Тема и компоненты — `@angarika/ui`; стили входят в `app.css`.
База Admin API вычисляется из URL бандла: консоль на `/admin/` ходит в
`/admin/api/*` (удобно для `angarika.ru/admin` без отдельного DNS), на `/` —
в `/api/*`; `AdminClient({ baseUrl })` переопределяет это явно.
Пакет не содержит Portal, визуального конструктора и произвольного JS
сторонних модулей.

## Разработка

```bash
pnpm --filter @angarika/console build
pnpm --filter @angarika/console test
pnpm --filter @angarika/console typecheck
```

`scripts/build.mjs` собирает `src/client/main.tsx` через esbuild в
`dist/assets/` и пишет `index.html`. Node-вход `src/index.ts` публикует только
путь к ассетам и список файлов.
