# Деплой сайта (angarika.ru)

Сайт — обычный Node-процесс: `node site/dist/server.js`, статика через
`serveStatic`. Домен `angarika.ru`, VPS (FirstVDS, `155.212.172.13`),
systemd + reverse proxy.

## DNS

| Тип | Имя   | Значение         |
| --- | ----- | ---------------- |
| `A` | `@`   | `155.212.172.13` |
| `A` | `www` | `155.212.172.13` |

TTL — 300–3600. Проверка после сохранения (все публичные резолверы):

```bash
Resolve-DnsName angarika.ru -Server 1.1.1.1
Resolve-DnsName www.angarika.ru -Server 8.8.8.8
```

IP в коде не фиксируется: сервер слушает `127.0.0.1:8080`, наружу — прокси.

## Сборка

```bash
pnpm install
pnpm -r build
pnpm --filter angarika-site build      # site/dist
pnpm --filter angarika-site generate:playground  # артефакты (или из коммита)
```

## systemd

```bash
sudo useradd --system --home /srv/angarika --shell /usr/sbin/nologin angarika
sudo cp site/deploy/angarika-site.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now angarika-site
```

## Reverse proxy (TLS)

Caddy:

```
angarika.ru {
  reverse_proxy 127.0.0.1:8080
}
```

Nginx:

```
server {
  listen 443 ssl http2;
  server_name angarika.ru;

  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

Кеш-заголовки приходят от `serveStatic`: HTML — `no-cache`, ассеты —
`immutable`; прокси их не переписывает.

## Проверка

```bash
curl -I https://angarika.ru/
curl -I https://angarika.ru/assets/site.css   # immutable
curl -I https://angarika.ru/playground/
```

## Замечания

- Порт/хост в коде по умолчанию `127.0.0.1:8080`; наружу — только через
  прокси.
- Секретов у сайта нет: он раздаёт статику.
- Домен и способ деплоя — единственное, что не зафиксировано кодом; смена
  провайдера не трогает приложение.
