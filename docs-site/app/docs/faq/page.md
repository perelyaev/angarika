# FAQ

## Нужен ли Node 24?

Да. Пакеты и CLI требуют Node 24+ (`engines`), потому что используют встроенный
`node:sqlite` и современные `Request`/`Response`. Более старые версии не
поддерживаются.

## Где живут зависимости UI?

В backend их нет: `react`/`react-dom` — peer-зависимости
`@angarika/render-react`, а клиентские адаптеры (`@angarika/react`,
`@angarika/vue`) ставятся в отдельный `web/` проект. `npm ls react` в каталоге
бэкенда должен быть пустым. Добавить `web/`: `angarika add render react`.

## Как сделать кастомную 404?

Создайте `app/404/page.tsx` и передайте её в handler:

```ts
createPageHandler({
  root: './app',
  buildDir: './.angarika/pages',
  pages,
  notFound: { route: '/404', file: 'app/404/page.tsx' },
});
```

Страница отрендерится в своей layout-цепочке с status 404. Без опции handler
отвечает текстовым 404.

## Почему нет hydration?

SSR-страницы — это HTML и ничего больше: нет клиентского бандла, гидратации,
`useEffect` и streaming. Интерактивность — отдельный клиентский слой
(`@angarika/react`/`@angarika/vue`), который живёт в `web/` и общается с API.
Для документации и контентных страниц этого достаточно, а страница остаётся
быстрой и предсказуемой.

## Почему задача выполнилась дважды?

SQLite-очередь даёт **at-least-once**: после падения воркера, истечения
visibility timeout или shutdown-release задача может прийти повторно. Handler
должен быть идемпотентным по бизнес-ключу. In-memory очередь — at-most-once и
теряет задачи при падении процесса.

## Как обновить поиск по докам?

Поисковый индекс собирается отдельным шагом:

```bash
pnpm --filter docs-site build     # pages:build → search:index → public → tsc
```

`pages:build --watch` индекс **не** пересобирает. После правок `page.md`
запустите `pnpm run search:index` или перезапустите `dev`/`build`.

## Почему `route:list` не видит файл?

Сканер смотрит `app/**/page.tsx|page.ts|page.md` и мутации рядом. Файлы вне
`app/`, неправильное имя (`page.mdx`) или конфликт «путь + метод» не попадут в
IR. `angarika route:list --verbose` покажет `operationId`/`cache`/`tags`.

## Есть ли ORM?

Нет. `@angarika/storage-sqlite` даёт KV-хранилище и миграции; SQL пишется
явно в `migrations/*.up.sql`/`down.sql`, сиды — `seeds/*.sql`. ORM можно
подключить в приложении, ядро об этом не знает.

## Можно ли это в прод?

Да, для single-node: Node 24, systemd, nginx, SQLite WAL. Нет встроенного
горизонтального масштабирования, HA, Redis-адаптера и серверного кэша страниц.
Очередь и хранилище — адаптеры за портами; внешняя БД — отдельная работа.
