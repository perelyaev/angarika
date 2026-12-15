# Docs-site MVP — дизайн

Статус: реализовано в `docs-site/` (10 контентных страниц, кастомная 404 через
`createPageHandler({ notFound })`); эксплуатация — в
[`docs-site/README.md`](../../docs-site/README.md).

Цель: 6–8 страниц документации на `angarika.ru`, собранных из `app/` через
`@angarika/render-react`: layouts + markdown + watch уже готовы.

## Размещение

Отдельный пакет `docs-site/` (не в `packages/`), собственный `package.json`,
зависимости `@angarika/node`, `@angarika/render-react`, `react`, `react-dom`.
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
  public/style.css
  server.ts
```

7 docs-разделов + индекс /docs + лендинг = 9.

## Shell и навигация

- корневой `layout.tsx` — `<html lang="ru">`, `<head>` с meta/OG, подключение
  `/style.css`, header, sidebar, footer;
- docs-layout — вложенный, добавляет breadcrumb/правый блок «на этой странице»;
- активный пункт — `pathname` из props layout;
- без клиентского JS; ссылки обычные `<a>`;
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
- 404 — страница «не найдено» с навигацией;
- кэш: `force-cache` не используем, `no-store`;
- security-заголовки: `X-Content-Type-Options`, `Referrer-Policy`.

## Сборка

- `pnpm --filter docs-site build`: `pages:build` + `tsc` сервера;
- сервер читает только `.angarika/pages/manifest.json`; `pages.json` и
  `route:list` не используются;
- `scripts/version.mjs` синхронизирует `ASSET_VERSION` с версией монорепо;
- статика `public/` копируется в `dist/public`.

## Деплой

- systemd `angarika-docs` на порту 3002;
- nginx: `angarika.ru` → 127.0.0.1:3002, `root /srv/angarika/docs-site`;
- TLS уже есть; healthcheck `/healthz`;
- smoke: `/`, 6 docs URL, `/healthz`, 404, проверка `<title>` и навигации.

## Тесты

- build fixture: все 9 страниц собираются, manifest kinds;
- SSR smoke: 200, `<title>`, sidebar, markdown HTML;
- 404, вложенный layout, активная ссылка;
- ссылки между страницами не ведут на 404 (краулер по HTML);
- сервер: `/healthz`.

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
- CSS: `?v=<version>` + `immutable`; HTML — `no-store`.
- Статика: nginx `try_files`, HTML проксируется на 3002.
- Сборка строго: `version → pages:build → search:index → public → tsc`; деплой после успеха.
