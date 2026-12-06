# Out-of-box install

`docker-compose.yml` поднимает приложение и Caddy в одном network namespace.
Caddy владеет `:80`/`:443`, получает Let's Encrypt-сертификат и передаёт
приложению реальный IP клиента через `X-Forwarded-For`. Приложение доверяет
только `127.0.0.1` — Caddy приходит именно оттуда.

```bash
ANGARIKA_DOMAIN=example.com docker compose up -d --build
```

Домен должен указывать A-записью на хост, а 80/443 — быть свободны. Это
единственное требование установки: продукт сам является TLS-входом, без
внешнего nginx и без PROXY protocol.

Проверка:

```bash
curl -fsS https://example.com/livez
curl -fsS https://example.com/readyz
```

Если 443 занят общим reverse proxy (исторический деплой angarika.ru), этот
compose не запустится. Это ограничение хостинга, а не продукта: для
per-IP rate limit нужен собственный TLS-вход либо PROXY protocol от внешнего
прокси.
