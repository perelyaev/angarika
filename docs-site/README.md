# docs-site

Документация Angarika на самом Angarika: `@angarika/render-react` рендерит
layouts + markdown в HTML, `@angarika/node` отдаёт это на `127.0.0.1:3002`.
Гидратации и клиентского бандла нет: навигация — обычные `<a>`, мобильный
сайдбар — `<details>`, а единственный inline-скрипт регистрирует service worker.

## Структура

```text
docs-site/
  app/
    layout.tsx                 # shell: html/head, header, sidebar, footer
    page.md                    # лендинг
    404/page.tsx               # кастомная 404 через notFound
    docs/layout.tsx            # breadcrumb + «на этой странице»
    docs/<section>/page.md     # 7 разделов + docs/page.md индекс
    offline/page.md            # офлайн-фолбэк (в поиск не входит)
  public/style.css             # единственный CSS, копируется в dist/public
  public/icons/icon-192.png    # иконки manifest, копируются в dist/public
  public/icons/icon-512.png
  server.ts                    # pages manifest + @angarika/pwa → handler → serve
  scripts/copy-public.mjs      # public → dist/public
  .angarika/pages/             # build-артефакт (gitignored): JS + manifest.json
  dist/                        # build-артефакт: server.js + public
```

Сервер читает **только** `.angarika/pages/manifest.json`: маршруты страниц и
`notFound` берутся оттуда, отдельного `pages.json`/повторного сканера нет.

## Скрипты

```bash
pnpm install                  # из корня монорепы
pnpm --filter docs-site build # version → pages:build → search:index → public → tsc
pnpm --filter docs-site dev   # version + pages:build + search:index + tsx server.ts
pnpm --filter docs-site start # node dist/server.js (после build)
pnpm --filter docs-site pages:watch # пересборка .md/.tsx при разработке
```

`build` строго последовательный: `scripts/version.mjs` →
`angarika pages:build` → `scripts/search-index.mjs` → копирование `public/` в
`dist/public` → `tsc -p tsconfig.build.json`. Parallel build или параллельный
`pages.json` не поддерживаются: единственный источник — manifest.

Локально: <http://127.0.0.1:3002>, healthcheck — `/healthz`.

## Переменные окружения

| Переменная | По умолчанию | Назначение                        |
| ---------- | ------------ | --------------------------------- |
| `PORT`     | `3002`       | порт приложения                   |
| `HOST`     | `127.0.0.1`  | интерфейс; наружу публикует nginx |
| `NODE_ENV` | —            | `production` на сервере           |

## Деплой

Порядок:

1. `pnpm install --frozen-lockfile` (нужны `@angarika/*`, `react`, `react-dom`).
2. `pnpm --filter docs-site build` — страницы, `dist/public`, `dist/server.js`.
3. `pnpm --filter docs-site test` — гейт перед выкладкой (опционально, но
   дёшево: 35 тестов).
4. Скопировать на сервер `docs-site/dist`, `docs-site/.angarika/pages`,
   `docs-site/package.json` и `node_modules` (или выполнить `npm ci --omit=dev`
   рядом). Исходники `app/` в проде не нужны.
5. `systemctl restart angarika-docs`, затем `curl -fsS /healthz` и smoke.

### systemd

```ini
[Unit]
Description=Angarika docs-site
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=angarika
Group=angarika
WorkingDirectory=/srv/angarika/docs-site
Environment=NODE_ENV=production
EnvironmentFile=/srv/angarika/docs-site/.env
ExecStart=/usr/bin/node dist/server.js
Restart=on-failure
RestartSec=2
TimeoutStopSec=10
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

`Restart=on-failure` поднимает упавший процесс; `SIGTERM` приходит в graceful
shutdown, приложение дожидается in-flight запросов.

### nginx

`try_files` отдаёт CSS и иконки напрямую из `dist/public`, HTML и
сгенерированные `/sw.js`, `/manifest.webmanifest` проксируются на 3002:

```nginx
server {
    listen 443 ssl http2;
    server_name angarika.ru;

    root /srv/angarika/docs-site;
    ssl_certificate     /etc/letsencrypt/live/angarika.ru/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/angarika.ru/privkey.pem;

    gzip on;
    gzip_types text/css application/javascript application/json text/html;

    location = /style.css {
        try_files /dist/public/style.css =404;
        add_header Cache-Control "public, max-age=31536000, immutable";
    }

    location /icons/ {
        root /srv/angarika/docs-site/dist/public;
        try_files $uri =404;
        add_header Cache-Control "public, max-age=86400";
        access_log off;
    }

    location / {
        proxy_pass http://127.0.0.1:3002;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Ссылка в HTML — `/style.css?v=1.9.5`: версия в query меняется при релизе,
поэтому `immutable` безопасен. Публичные HTML-страницы (`/`, `/docs/*`, `/offline`)
отдаются docs-сервером с `Cache-Control: public, max-age=0, must-revalidate`,
чтобы service worker мог их кэшировать; `/docs/search`, `/healthz` и 404
остаются `no-store`. `/sw.js` отдаётся с `text/javascript`, manifest — с
`application/manifest+json`.

### Smoke

```bash
curl -fsS http://127.0.0.1:3002/healthz                 # ok
curl -fsS http://127.0.0.1:3002/ | grep '<title>'       # лендинг
curl -fsS http://127.0.0.1:3002/docs/getting-started    # 200
curl -s -o /dev/null -w '%{http_code}\n' \
  http://127.0.0.1:3002/no-such-page                    # 404 (кастомная)
```

## Тесты

```bash
pnpm --filter docs-site test
```

- `build.test.ts` — сборка реального `app/`: 11 контентных страниц + 404,
  manifest kinds (`page`/`layout`/`markdown`/`module`), markdown-модуль без JSX.
- `server.test.ts` — настоящий `pages:build`, затем SSR smoke (title, sidebar,
  markdown, CSS-версия), лендинг без docs-layout, кастомная 404 в layout,
  `/healthz`, `style.css` (immutable), security-заголовки, краулер внутренних
  ссылок (без `#` и `https`), проверка якорей «на этой странице», manifest,
  `/sw.js`, PNG-иконки, `/offline`, cache-control и отсутствие офлайн-страницы
  в поисковом индексе.
- `scripts.test.ts` — порядок шагов `build`, dev/start, зависимости и структура.

## Ограничения

- контент — копии `docs/*.md`; дрейф лечится сверкой позже, не генерацией;
- без клиентского бандла и гидратации; поиск серверный, подсветка кода — на
  этапе сборки; клиентский JS — только регистрация SW;
- `llms.txt` генерируется отдельно и в docs-site не входит;
- публичные страницы кэшируются с `public, max-age=0, must-revalidate`;
  поиск, 404 и healthz — `no-store`. SW (генерируется из `@angarika/pwa` через
  `manifest.hash` сборки страниц) прекашит `/`, `/docs`, `/offline`, версию
  `/style.css`, `/favicon.svg` и обе иконки; статику в проде отдаёт nginx.

## Поиск

`/docs/search?q=…` — SSR-страница без клиентского JS. Индекс
`.angarika/pages/search-index.json` собирается скриптом
`scripts/search-index.mjs` из `manifest.json` (kind=markdown, кроме
`/docs/search` и `/offline`) после `pages:build`. Нормализация одна
(`normalizeSearchText`), AND-семантика,
сниппет из оригинального текста. `watch` индекс не пересобирает: после правок
запустите `pnpm run search:index` или перезапустите `dev`.
