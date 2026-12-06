# Деплой сайта (angarika.ru)

Сайт — обычный Node-процесс: `node site/dist/server.js`, статика через
`serveStatic`. Домен `angarika.ru`, VPS (FirstVDS, `155.212.172.13`),
systemd + reverse proxy.

## Перед анонсом: whois

`angarika.ru` зарегистрирован (REGRU-RU, NS `ns1/ns2.reg.ru`, приватный
владелец) — конфликтов с чужим проектом нет. Соседний `angarik.ru` — отдельная
история (выставлен на продажу), блокером не является.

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

## Фактический сервер (155.212.172.13)

Ubuntu 24.04, nginx 1.30 уже занят другими сайтами (80/443), поэтому:

- Node 24 — отдельно в `/opt/node24` (системный Node 22 не трогаем: на нём
  живут другие проекты), pnpm 11.28.5 — в `/opt/node24/bin`;
- код — `/srv/angarika/backend`, пользователь `angarika`;
- unit — `/etc/systemd/system/angarika-site.service`
  (`ExecStart=/opt/node24/bin/node site/dist/server.js`);
- окружение — `/etc/angarika/site.env` (600);
- **443 занят stream-модулем** (SNI-роутинг других сайтов): stream
  проксирует на `127.0.0.1:8444`, где живут `listen 127.0.0.1:8444 ssl`
  vhost'ы. Поэтому angarika-vhost — **на 8444**, а не на 443; 80 — ACME и
  редирект;
- nginx-vhost — `/etc/nginx/conf.d/angarika.conf`;
- статика и playground читаются с диска, запись не нужна.

Сертификат: `angarika.ru` + `www.angarika.ru`, Let's Encrypt (email
`admin@angarika.ru`), истекает 2027-03-04, `certbot renew --dry-run` —
успешно, таймер `certbot.timer` активен. MX у домена пока нет: ящик
`admin@angarika.ru` нужно завести отдельно (REG.RU/Яндекс 360), на TLS это
не влияет.

## Сборка и деплой

```bash
pnpm install
pnpm -r build
pnpm --filter angarika-site build      # site/dist
pnpm --filter angarika-site generate:playground  # или из коммита

sudo useradd --system --home /srv/angarika --shell /usr/sbin/nologin angarika
sudo mkdir -p /etc/angarika
sudo cp site/deploy/site.env.example /etc/angarika/site.env
sudo chmod 600 /etc/angarika/site.env
sudo cp site/deploy/angarika-site.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now angarika-site
```

**Секреты — только через окружение:** `EnvironmentFile=-/etc/angarika/site.env`
(права 600, вне репозитория). У сайта секретов нет, но когда появятся
(например, ключ auth для живого демо) — они живут здесь, не в git.
`ANGARIKA_LOG_LEVEL=info` задаётся явно, чтобы не зависеть от дефолта молча.

**Логи — journald:** `stderrLogger` пишет в stderr, ротация — забота journald
(`SystemMaxUse=...` в `journald.conf`); своя ротация не нужна.

## Reverse proxy (TLS)

Caddy (проксирует upgrade из коробки):

```
angarika.ru {
  reverse_proxy 127.0.0.1:8080
}
```

Nginx — **обязательно** заголовки upgrade, иначе WS «локально работает, за
прокси — нет»:

```
map $http_upgrade $connection_upgrade {
  default upgrade;
  ''      close;
}

server {
  listen 443 ssl http2;
  server_name angarika.ru;

  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

**Не использовать `$proxy_add_x_forwarded_for` в этой топологии**: он
сохраняет клиентский левый хвост, и при stream-хопе, где справа стоит
`127.0.0.1`, этот хвост становится ключом rate limit. `$remote_addr`
перезаписывает заголовок и не даёт подмены, но при потоке 443→8444 он равен
`127.0.0.1`; см. раздел ниже.

Кеш-заголовки приходят от `serveStatic`: HTML — `no-cache`, ассеты —
`immutable`; прокси их не переписывает.

## Реальный IP клиента и rate limit

Код сайта берёт ключ лимита из `ctx.ip` и **не читает X-Forwarded-For сам**.
Транспорт доверяет XFF только адресам из `trustedProxies`
(`TRUSTED_PROXIES`, по умолчанию `127.0.0.1`).

Текущая схема `stream 443 → 127.0.0.1:8444` **не передаёт PROXY protocol**,
поэтому в HTTPS-vhost `$remote_addr` равен `127.0.0.1`, и все клиенты
попадают в один bucket. Это безопасно от подмены XFF (vhost перезаписывает
заголовок через `$remote_addr`), но лимит становится глобальным: 6-й POST
`/contact` за окно отклоняется для всего сайта.

Чтобы получить per-IP лимит, нужен один из вариантов:

1. `proxy_protocol on` в stream и `listen 127.0.0.1:8444 ssl proxy_protocol;`
   в vhost — но это затрагивает все сайты на общем 443, не только Angarika;
2. отдельный публичный listener/адрес для Angarika с PROXY protocol;
3. TLS-терминация и HTTP-прокси на одном хосте без stream-хопа.

Проверка после изменения:

```bash
nginx -T | grep -nE 'proxy_protocol|8444'
# в vhost должен быть $remote_addr реального клиента, а не 127.0.0.1
```

До исправления топологии не заявляем «per-IP rate limit на проде»: код
готов, но адрес клиента не доходит. Interim-решение — глобальный предохранитель:

- `CONTACT_LIMIT` (по умолчанию 5/час) задаёт общий cap; его может исчерпать
  любой актор, временно закрыв форму всем. Это осознанная цена, а не
  per-IP защита;
- лимит считается **до** валидации, поэтому мусорные POST тоже тратят квоту;
- нужен алерт на всплеск 429 и на число писем/час, иначе атака неотличима
  от роста;
- `CONTACT_LIMIT` только двигает порог; «отключить лимит» = убрать limiter
  или форму, а не выставить 0 (валидация требует положительное целое);
- задача на настоящий per-IP с отдельным IP остаётся в трекере, P0 не
  закрывается как fixed.

## TLS

После полного распространения DNS (проверить на 1.1.1.1 и 8.8.8.8):

```bash
certbot --nginx -d angarika.ru -d www.angarika.ru --redirect \
  -m admin@angarika.ru --agree-tos -n
```

Плагин `python3-certbot-nginx` установлен; сертификат и редирект 80→443
certbot добавляет сам. На этом сервере 443 занят stream — блок
`listen 127.0.0.1:8444 ssl` в `angarika.conf` (см. выше) и есть точка
терминации; сертификат подключается к ней.

## Проверка после деплоя

```bash
curl -I https://angarika.ru/                    # 200, cache-control: no-cache
curl -I https://angarika.ru/assets/site.css     # 200, immutable
curl -I https://angarika.ru/healthz             # 200, {"ok":true}
curl -I https://angarika.ru/playground/         # 200
curl "https://angarika.ru/assets/..%2f..%2fetc%2fpasswd"   # 404
```

WS-эхо через домен (после подключения живого демо): подписка `connectWsChat`
на `wss://angarika.ru/chat` получает `WsChatOutbound`.

## Релиз

После того как сайт отвечает:

```bash
node scripts/release.mjs patch        # dry-run
node scripts/release.mjs patch --publish
```

11 пакетов синхронно, 2FA на npm включён. README и шаблон
`create-angarika-backend` уже ссылаются на `angarika.ru`.

## Замечания

- Порт/хост в коде по умолчанию `127.0.0.1:8080`; наружу — только через
  прокси.
- Сайт только читает файлы: `ProtectSystem=strict` без `ReadWritePaths` —
  намеренно (в юните это комментарий).
- Домен и способ деплоя — единственное, что не зафиксировано кодом; смена
  провайдера не трогает приложение.
