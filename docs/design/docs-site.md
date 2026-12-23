# Docs-site MVP — дизайн

Статус: исторический дизайн; сайт вынесен в приватный репозиторий
[`perelyaev/angarika.ru`](https://github.com/perelyaev/angarika.ru)
(11 контентных страниц, включая `/offline`, кастомная 404 через
`createPageHandler({ notFound })`, PWA на `@angarika/pwa`).

Цель: 6–8 страниц документации на `angarika.ru`, собранных из `app/` через
`@angarika/render`: layouts + markdown + watch уже готовы.

## Размещение

Отдельный пакет `docs-site/` (не в `packages/`), собственный `package.json`,
зависимости `@angarika/node`, `@angarika/pwa`, `@angarika/render`, `react`,
`react-dom`.
Сборка — `angarika pages:build`, запуск — `node dist/server.js`.

```
docs-site/
  app/
    layout.tsx              # shell: <html>, nav, sidebar, footer
    page.md                 # лендинг «Angarika»
    docs/
      layout.tsx            # docs-shell/sidebar
      getting-started/page.md
      routing/page.md
      queue/page.md
      react/page.md
      cli/page.md
      deployment/page.md
      faq/page.md
      search/page.tsx
    offline/page.md       # офлайн-фолбэк
  public/style.css
  public/icons/icon-192.png
  public/icons/icon-512.png
  server.ts
```

7 docs-разделов + индекс /docs + поиск + лендинг + `/offline` = 11 контентных
страниц (плюс 404).

## Shell и навигация

- корневой `layout.tsx` — `<html lang="ru">`, `<head>` с meta/OG, подключение
  `/style.css`, header, sidebar, footer;
- docs-layout — вложенный, добавляет breadcrumb/правый блок «на этой странице»;
- активный пункт — `pathname` из props layout;
- без гидратации и клиентского бандла; ссылки обычные `<a>`; единственный
  inline-скрипт регистрирует `/sw.js`;
- мобильная вёрстка — CSS grid, sidebar сворачивается в `<details>`.

## Контент

- markdown из существующих `README.md`/`docs/*.md`, сокращённый до 1–2 экранов
  на страницу; quick start — первый экран;
- код-блоки без подсветки (MVP), якоря заголовков уже есть;
- ссылки между страницами — абсолютные `/docs/...`;
- `llms.txt` генерируется отдельно, не входит в MVP.

## Сервер

```ts
const pages = manifest.pages; // manifest.json из pages:build
const handler = createPageHandler({ root, buildDir, pages, notFound });
serve(createApp().get('/*', handler), { port: 3002, host: '127.0.0.1' });
```

- `/healthz` — 200 `ok`;
- `/docs/*` — страницы; `/` — лендинг;
- `/offline` — офлайн-фолбэк; `/manifest.webmanifest` и `/sw.js` генерируются
  в `server.ts` через `buildManifest` / `buildServiceWorker`;
- 404 — страница «не найдено» с навигацией;
- публичные HTML (`/`, `/docs/*`, `/offline`) — `public, max-age=0, must-revalidate`;
  `/docs/search`, 404 и `/healthz` — `no-store`;
- security-заголовки: `X-Content-Type-Options`, `Referrer-Policy`.

## Сборка

- `pnpm --filter docs-site build`: `pages:build` + `tsc` сервера;
- сервер читает только `.angarika/pages/manifest.json`; `pages.json` и
  `route:list` не используются;
- `scripts/version.mjs` синхронизирует `ASSET_VERSION` с версией монорепо;
- статика `public/` (включая `icons`) копируется в `dist/public`;
- SW версионируется `manifest.hash` сборки страниц; precache: `/`, `/docs`,
  `/offline`, `/style.css?v=<ASSET_VERSION>`, `/favicon.svg`, обе иконки;
- `/docs/search`, `/healthz`, `/sw.js`, `/manifest.webmanifest` — network-only.

## Деплой

- systemd `angarika-docs` на порту 3002;
- nginx: `angarika.ru` → 127.0.0.1:3002, `root /srv/angarika/docs-site`;
- nginx отдаёт `/style.css` и `/icons/` статикой из `dist/public`;
  `/sw.js` и `/manifest.webmanifest` проксируются с MIME от docs-сервера;
- TLS уже есть; healthcheck `/healthz`;
- smoke: `/`, 6 docs URL, `/healthz`, 404, проверка `<title>` и навигации.

## Тесты

- build fixture: все 11 контентных страниц собираются, manifest kinds;
- SSR smoke: 200, `<title>`, sidebar, markdown HTML;
- 404, вложенный layout, активная ссылка;
- ссылки между страницами не ведут на 404 (краулер по HTML);
- сервер: `/healthz`, manifest/sw/icons, `/offline`, cache-control, исключение
  `/offline` из поискового индекса.

## Открытые решения

1. Контент копируем в `docs-site/app/**/page.md` или генерируем из `docs/`
   скриптом? Предлагаю копию — docs-site не зависит от внутренних docs.
2. Домен: `angarika.ru` целиком docs-site или `docs.angarika.ru`?
3. Стили: один CSS-файл без фреймворка — ок?
4. 7 страниц достаточно или добавить `mcp`/`openapi`?
5. Кэш/сжатие: nginx gzip + `Cache-Control` для CSS?

## Решения после design-review

- **Один манифест.** Сервер читает `manifest.json` из `pages:build`; никакого
  параллельного `pages.json`/`route:list`/повторного сканера.
- **Кастомная 404 — опция `createPageHandler({ notFound })`.** `notFound` —
  `PageRoute` (например, `{ route: '/404', file: 'app/404/page.tsx' }`);
  handler рендерит её с status 404 в той же layout-цепочке.
- Контент — копии `page.md`; дрейф лечится сверкой позже, не генерацией.
- `angarika.ru` целиком: `/` — лендинг, `/docs/*` — документация.
- CSS: `?v=<version>` + `immutable`; публичный HTML — `public, max-age=0,
must-revalidate`, служебный (поиск/404/healthz) — `no-store`.
- Статика: nginx `try_files` для CSS/иконок, HTML, SW и manifest проксируются
  на 3002.
- Сборка строго: `version → pages:build → search:index → public → tsc`; деплой после успеха.

## PWA (docs-only, 1.18.1)

- `@angarika/pwa` — workspace-зависимость `docs-site`; публичные пакеты не
  менялись.
- `server.ts` отдаёт `/manifest.webmanifest` (`application/manifest+json`),
  `/sw.js` (`text/javascript`, `Service-Worker-Allowed: /`) и PNG-иконки
  192/512; иконки в проде отдаёт nginx из `dist/public/icons`.
- `/offline` — markdown-страница, исключена из `search-index.mjs`; заголовок
  `Нет сети — Angarika`.
- Проверено в реальном Edge через Playwright: manifest без ошибок, иконки
  декодируются 192×192/512×512, SW контролирует страницу, офлайн работают
  посещённые `/docs/*` и precached `/docs` со стилями, непосещённый `/docs/routing`
  показывает `/offline`, `/docs/search` остаётся сетевым, 115 query-запросов
  вытесняются до лимита 100 без потери precache, обновление версии SW удаляет
  старый кэш и сохраняет офлайн- `/docs`.
