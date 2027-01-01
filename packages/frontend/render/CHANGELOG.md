# @angarika/render

## 4.26.4

### Patch Changes

- 5b53b77: `cacheTtlMs: 0` детерминированно отключает кеш фрагментов: раньше проверка
  `Date.now() - cachedAt <= 0` могла переиспользовать фрагмент, если два перехода
  попали в одну миллисекунду, и тест падал на быстрых CI-раннерах.

## 4.26.3

### Patch Changes

- Клиентская навигация больше не роняет страницу при быстрых переходах:
  `AbortError` отменённого `ViewTransition` (новый переход отменил предыдущий)
  считается штатным и не попадает в unhandled rejection.

## 4.26.2

### Patch Changes

- RSC-router поддерживает CJS-interop `react-server-dom-webpack/client.browser`
  в esbuild-бандле: `createFromFetch` может приходить в `default`, а не только
  именованным экспортом.

## 4.26.1

### Patch Changes

- RSC-router лениво импортирует `react-server-dom-webpack/client.browser` после
  установки webpack-шима: парсер обращается к `__webpack_require__.u` при
  инициализации и падал в браузере при статическом импорте.

## 4.26.0

### Minor Changes

- RSC-клиентская граница на нативных Flight-ссылках: RSC-сборка использует
  `createClientModuleProxy`, handler передаёт client manifest, router ставит
  webpack-шим и предзагружает бандлы. Placeholder-монтирование больше не
  требуется.

## 4.25.0

### Minor Changes

- Клиентские модули в RSC: `buildPages` собирает `buildDir/__rsc` с
  placeholder-прокси без SSR-копий, а `mountRscNavigation({ clientModules })`
  монтирует компоненты после коммита Flight-дерева. Flight-нативной гидратации
  пока нет.

## 4.24.0

### Minor Changes

- `interceptForms` в клиентской навигации: GET-формы (поиск, фильтры)
  превращаются в навигацию с query-строкой; POST, `target` и
  `data-angarika-nav="false"` не перехватываются.

## 4.23.0

### Minor Changes

- RSC-router: кеш Flight-деревьев (50), prefetch по hover/focus, отмена
  устаревшего запроса, `onStart`/события навигации и handle с `navigate()` /
  `destroy()`.

## 4.22.0

### Minor Changes

- TTL кеша навигационных фрагментов: `cacheTtlMs` (по умолчанию 30 секунд);
  устаревшая запись перезапрашивается, `invalidate()` по-прежнему сбрасывает кеш.

## 4.21.0

### Minor Changes

- `prefetchViewport` в клиентской навигации: ссылки, попавшие во viewport
  (`IntersectionObserver`, rootMargin 200px), prefetch'атся автоматически; после
  подмены страницы наблюдаются новые ссылки.

## 4.20.1

### Patch Changes

- Навигационный payload markdown-страницы сохраняет полный `<title>` из
  документа (с суффиксом layout), а frontmatter-title остаётся fallback'ом.

## 4.20.0

### Minor Changes

- Markdown-страницы отдаются навигационным фрагментом: готовый HTML
  оборачивается в layout-цепочку, поэтому docs-разделы тоже работают через
  клиентскую навигацию.

## 4.19.0

### Minor Changes

- `mountClientNavigation` возвращает `navigate()` (программная навигация),
  `invalidate()` (сброс кеша фрагментов) и `destroy()`. Переход с `#hash`
  скроллит к цели после подмены.

## 4.18.0

### Minor Changes

- `head` в навигационном payload: клиентская навигация обновляет
  `meta[name|property]` и SEO-`link[rel]` (canonical/alternate/prev/next),
  не трогая стили, скрипты и иконки. `collectHeadTags` экспортирован.

## 4.17.0

### Minor Changes

- Пул RSC-worker'ов: простаивающие worker'ы переиспользуются (до двух), на время
  запроса делают `ref`, после — `unref`; таймаут/ошибка уничтожают worker.
  `disposeRscPool()` останавливает пул.

## 4.16.0

### Minor Changes

- Доступность клиентской навигации: после подмены фокус переводится на
  `main`/`[role="main"]`/`h1` (`focus`, `focusSelector`), заголовок объявляется
  через `aria-live` (`announce`). Обе опции включены по умолчанию.

## 4.15.0

### Minor Changes

- Событие `angarika:navigate` и `onNavigate` получают `client.modules` из
  навигационного payload: placeholders страницы можно сразу передать в
  `mountClientModules().mountFrom(...)`.

## 4.14.0

### Minor Changes

- Клиентские placeholders в навигационном payload: ответ фрагмента содержит
  `data.client.modules` (`{ id, export?, props }`), а `mountClientModules`
  получил `mountFrom(placeholders)` — монтирование по payload без повторного
  сканирования DOM.

## 4.13.1

### Patch Changes

- `mountClientModules` кеширует загруженные бандлы: несколько placeholders
  одного модуля и повторные навигации не делают повторный `import`. Ошибка
  загрузки не кешируется.

## 4.13.0

### Minor Changes

- Server action refs для клиентских компонентов: `serverAction('save')`
  сериализуется как тег, на клиенте восстанавливается функция и отправляет
  `POST` с `$action` на текущий путь (FormData, same-origin).

## 4.12.0

### Minor Changes

- Сериализация rich props клиентских компонентов: host-элементы в children,
  `Date`, массивы и plain object проходят через границу; функции, символы,
  `bigint` и React-компоненты в children дают actionable `TypeError`.

## 4.11.0

### Minor Changes

- SSR и гидратация клиентских компонентов: серверная сборка делает SSR-копии
  `'use client'`-модулей в `buildDir/__client`, proxy рендерит их с
  `data-client-hydrate="1"`, `mountClientModules` гидрирует через `hydrateRoot`
  вместо `createRoot`.

## 4.10.0

### Minor Changes

- Named-экспорты `'use client'`-модулей: серверный proxy экспортирует их
  поимённо с `data-client-export`, `mountClientModules` выбирает нужный экспорт.
  Появилась зависимость `es-module-lexer` для анализа экспортов после снятия
  JSX/типов.

## 4.9.0

### Minor Changes

- Автоматическая клиентская граница: default-импорт `'use client'`-модуля в
  серверной сборке заменяется proxy-компонентом с `data-client-module` и
  `data-client-props`; клиентский бандл собирается из настоящего модуля.
  Named-импорты пока не поддерживаются.

## 4.8.0

### Minor Changes

- Монтирование клиентских модулей: серверный `ClientModule` оставляет
  placeholder, `@angarika/render/client-modules` загружает бандл из
  `manifest.client` и рендерит компонент с props; после `angarika:navigate`
  placeholders пересканируются.

## 4.7.0

### Minor Changes

- Экспериментальный клиентский router для RSC: `@angarika/render/rsc-client`
  рендерит Flight-дерево в контейнер, обновляет history и обрабатывает
  `popstate`. `createPageHandler({ rscSkipRootLayout: true })` исключает
  корневой layout из payload.

## 4.6.0

### Minor Changes

- Экспериментальный RSC payload: `createPageHandler({ rsc: true })` и заголовок
  `x-angarika-rsc: 1` отдают Flight-поток (`text/x-component`) из отдельного
  worker'а с условием `react-server`. Основной SSR-процесс не меняется.

### Patch Changes

- Updated dependencies [c0efe4c]
  - @angarika/core@3.35.0

## 4.5.0

### Minor Changes

- Клиентская навигация: prefetch фрагментов на hover/focus, кеш на 50
  записей, View Transitions (если поддерживаются), события
  `angarika:navigate-start`/`angarika:navigate-end` и атрибут
  `data-angarika-navigating`.

## 4.4.0

### Minor Changes

- Клиентский runtime навигации `@angarika/render/client` (ADR 0012, срез 3):
  перехват same-origin ссылок, подмена body/title по фрагменту, history,
  popstate и восстановление скролла, событие `angarika:navigate`.

## 4.3.0

### Minor Changes

- Клиентская навигация (ADR 0012, срез 2): запрос с заголовком
  `x-angarika-navigation: 1` получает JSON-фрагмент `{ pathname, html, title }`
  вместо документа. Layout может экспортировать `data()` для свежих пропсов
  при переходах. Ответы фрагмента — `no-store` с `Vary`.

## 4.2.0

### Minor Changes

- Клиентская граница (ADR 0012, срез 1): модули с `'use client'` в прологе
  получают отдельный ESM-бандл. `buildPages` принимает `clientDir` и возвращает
  `manifest.client` со списком модулей и хешем; `angarika pages:build` пишет
  клиентский граф в `public/client` и поддерживает `--no-client`.

## 4.1.0

### Minor Changes

- Server actions для страниц: `export const actions = { name(context) }` и
  обычная POST-форма с полем `$action`. Handler вызывает действие до рендера,
  проверяет origin/content-type, поддерживает собственный `Response` и `303`
  (PRG) без клиентского JS и RSC.

## 4.0.0

### Major Changes

- Angarika 4.0: минимальная версия React — 19. Peer-диапазоны
  `react`/`react-dom` подняты до `>=19 <20`; публичный API не удалён.
  Инструкция — `docs/migration-4.0.md`.

## 3.36.2

### Patch Changes

- Streaming SSR: ошибка `data()` после отправки shell отдаётся клиенту с digest
  `stream-error`, текст исключения не попадает в production-HTML.

## 3.36.1

### Patch Changes

- `sitemap.ts`: лимиты спецификации — 50 000 URL на файл и 2048 байт на `<loc>`.

## 3.36.0

### Minor Changes

- Метаданные из `layout.tsx`: `metadata` layout задаёт defaults для страниц
  (root → leaf), `metadata`/`generateMetadata` страницы перекрывает их.
  Работает в SSR и SSG, включая default shell и streaming.

## 3.35.0

### Minor Changes

- Streaming SSR через `createPageHandler({ streaming: true })`: layout-shell
  отдаётся сразу, страница — после `data()`, fallback из ближайшего
  `loading.tsx`. Требуется React 19; ответ всегда `no-store`.
