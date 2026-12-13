# Деплой

Минимальный прод — Node 24, systemd и nginx перед приложением. Статика
(например, CSS docs-site) отдаётся nginx'ом, HTML проксируется на локальный
порт приложения.

## Переменные окружения

```bash
NODE_ENV=production
PORT=3002
HOST=127.0.0.1
```

Секреты (`AUTH_SECRET`, SMTP, токены) — в `EnvironmentFile`, не в unit-файле.
Приложение слушает только loopback: наружу его публикует nginx.

## systemd

```ini
[Unit]
Description=Angarika docs
After=network.target

[Service]
Type=simple
User=angarika
WorkingDirectory=/srv/angarika/docs-site
EnvironmentFile=/srv/angarika/docs-site/.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/node dist/server.js
Restart=on-failure
RestartSec=2
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

`Restart=on-failure` поднимает процесс после падения; `SIGTERM` приходит в
graceful shutdown и дожидается in-flight запросов.

## nginx

```nginx
server {
    listen 443 ssl http2;
    server_name angarika.ru;

    root /srv/angarika/docs-site;

    location /style.css {
        try_files /dist/public/style.css =404;
        add_header Cache-Control "public, max-age=31536000, immutable";
    }

    location / {
        proxy_pass http://127.0.0.1:3002;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

`try_files` отдаёт статику напрямую, остальное уходит приложению. HTML не
кэшируется: страницы отдают `no-store`.

## Smoke-проверка

```bash
curl -fsS http://127.0.0.1:3002/healthz
curl -fsS http://127.0.0.1:3002/ | grep -o '<title>[^<]*'
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3002/docs/getting-started
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3002/no-such-page  # 404
```

Healthcheck `/healthz` возвращает `ok`; 404 — кастомная страница с навигацией.
