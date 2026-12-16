# Деплой

Минимальный прод — Node 24, systemd и nginx перед приложением. HTML
проксируется на loopback-порт; CSS/favicon отдаёт nginx напрямую.

## Переменные окружения

```bash
NODE_ENV=production
PORT=3002
HOST=127.0.0.1
```

Секреты (`AUTH_SECRET`, SMTP, токены) — в `EnvironmentFile`, не в unit-файле.
`EnvironmentFile=-/etc/angarika/docs.env`: минус делает файл необязательным.

### Сборка и выкладка

```bash
pnpm install --frozen-lockfile
pnpm --filter docs-site build
# pages:build → search:index → copy-public → tsc → dist/

rsync -a --delete docs-site/dist/ /srv/angarika/docs-site/dist/
rsync -a --delete docs-site/.angarika/pages/ /srv/angarika/docs-site/.angarika/pages/
rm -rf /srv/angarika/docs-site.prev
cp -a /srv/angarika/docs-site /srv/angarika/docs-site.prev
systemctl restart angarika-docs
curl -fsS http://127.0.0.1:3002/healthz
```

Порядок фиксирован: `pages:build` → `search:index` → `copy-public` → `tsc`.
`dist/public` и `.angarika/pages` — обязательные артефакты; без манифеста или
поискового индекса сервер не стартует.

## systemd

```ini
[Unit]
Description=Angarika docs
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=angarika
Group=angarika
WorkingDirectory=/srv/angarika/docs-site
EnvironmentFile=-/etc/angarika/docs.env
Environment=NODE_ENV=production
Environment=PORT=3002
Environment=HOST=127.0.0.1
ExecStart=/opt/node24/bin/node dist/server.js
Restart=on-failure
RestartSec=2
TimeoutStopSec=15
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes

[Install]
WantedBy=multi-user.target
```

`Restart=on-failure` поднимает процесс после падения; `SIGTERM` уходит в
graceful shutdown, `TimeoutStopSec` должен быть больше времени дренажа.

## nginx

```nginx
server {
    listen 443 ssl http2;
    server_name angarika.ru;

    # Статика напрямую; HTML — на 3002.
    location = /style.css {
        root /srv/angarika/docs-site/dist/public;
        add_header Cache-Control "public, max-age=31536000, immutable";
    }

    location = /favicon.svg {
        root /srv/angarika/docs-site/dist/public;
        add_header Cache-Control "public, max-age=86400";
    }

    location = /favicon.ico {
        return 301 https://$host/favicon.svg;
    }

    # Артефакты сборки не являются публичным интерфейсом.
    location ^~ /.angarika/ {
        return 404;
    }

    location / {
        proxy_pass http://127.0.0.1:3002;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_read_timeout 60s;
    }
}
```

`location =` не отдаёт `/style.css/` и не ищет файлы для HTML-путей. HTML
отдаётся с `no-store`; статика иммутабельна по версии в ссылке.

## Smoke-проверка

```bash
curl -fsS http://127.0.0.1:3002/healthz            # ok
curl -fsS http://127.0.0.1:3002/ | grep -o '<title>[^<]*'
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3002/docs/getting-started
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3002/no-such-page  # 404
curl -fsS 'http://127.0.0.1:3002/docs/search?q=queue'
```

Снаружи дополнительно:

```bash
curl -fsS https://angarika.ru/healthz
curl -sI https://angarika.ru/docs/queue | grep -i cache-control   # no-store
```

`/healthz` — `ok`; 404 — кастомная страница в layout; поиск читает
`search-index.json`: отсутствие индекса **на старте** — отказ старта,
исчезновение после старта — `503 search_unavailable`.

### Откат

```bash
systemctl stop angarika-docs
rsync -a --delete /srv/angarika/docs-site.prev/ /srv/angarika/docs-site/
systemctl start angarika-docs
```

Держите предыдущий `dist/` и `.angarika/pages/` рядом; база и секреты не
входят в артефакты страниц.
