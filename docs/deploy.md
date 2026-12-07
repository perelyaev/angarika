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
- **443 — HAProxy** (TLS pass-through, SNI): `angarika.ru`/`www` идут на
  `127.0.0.1:9444` с `send-proxy-v2`, `demo.angarika.ru` — на `9445`;
  остальные сайты — на прежний `8444`, TURN — на `5349`, `nip.io` — на `8443`.
  Nginx-vhost'ы Angarika слушают `proxy_protocol`, поэтому получают реальный
  IP клиента; 80 — ACME и редирект;
- **trust boundary:** `9444`/`9445` слушают только loopback и доверяют
  PROXY-заголовку; локальный root/процесс может его подделать. Не выносить
  эти порты на `0.0.0.0`;
- nginx-vhost — `/etc/nginx/conf.d/angarika.conf`;
- статика и playground читаются с диска, запись не нужна.

Сертификат: `angarika.ru` + `www.angarika.ru`, Let's Encrypt (email
`admin@angarika.ru`), истекает 2027-03-04. `certbot renew --dry-run
--no-random-sleep-on-renew` подтвердил renewal для angarika.ru и
demo.angarika.ru; poputny.ru в том же прогоне падает (чужой сайт, вне
Angarika). Таймер `certbot.timer` активен. MX: `angarika.ru → mail.angarika.ru`,
Postfix/Dovecot работают, `info@angarika.ru` — реальный ящик. Для алертов
заводится отдельный `alerts@angarika.ru`, чтобы не смешивать мониторинг с
заявками контактной формы.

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
сохраняет клиентский левый хвост, и при чужом прокси этот хвост может стать
ключом rate limit. `$remote_addr` перезаписывает заголовок и не даёт подмены.

Кеш-заголовки приходят от `serveStatic`: HTML — `no-cache`, ассеты —
`immutable`; прокси их не переписывает.

## Реальный IP клиента и rate limit

Код сайта берёт ключ лимита из `ctx.ip` и **не читает X-Forwarded-For сам**.
Транспорт доверяет XFF только адресам из `trustedProxies`
(`TRUSTED_PROXIES`, по умолчанию `127.0.0.1`).

Универсальная схема на этом сервере:

```
HAProxy :443 (SNI, TLS passthrough)
  angarika.ru/www -> 127.0.0.1:9444 send-proxy-v2
  demo.angarika.ru -> 127.0.0.1:9445 send-proxy-v2
  turn...          -> 127.0.0.1:5349 (без PROXY protocol)
  nip.io           -> 127.0.0.1:8443
  default          -> 127.0.0.1:8444 (остальные сайты)
```

В vhost Angarika:

```nginx
listen 127.0.0.1:9444 ssl proxy_protocol;
set_real_ip_from 127.0.0.1;
real_ip_header proxy_protocol;
proxy_set_header X-Forwarded-For $remote_addr;
```

`$remote_addr` становится реальным адресом клиента, HAProxy не трогает
остальные backend'ы и TURN. Проверка:

```bash
nginx -T | grep -nE 'proxy_protocol|real_ip|9444'
curl -skI --resolve angarika.ru:443:127.0.0.1 https://angarika.ru/livez
```

`CONTACT_LIMIT` теперь работает per-IP. Значение 30 на проде — запас под
реальный трафик; дефолт приложения остаётся 5.

## TLS

После полного распространения DNS (проверить на 1.1.1.1 и 8.8.8.8):

```bash
certbot --nginx -d angarika.ru -d www.angarika.ru --redirect \
  -m admin@angarika.ru --agree-tos -n
```

Плагин `python3-certbot-nginx` установлен; сертификат и редирект 80→443
certbot добавляет сам. На этом сервере 443 — HAProxy (TLS pass-through),
точка терминации — `listen 127.0.0.1:9444 ssl proxy_protocol` в
`angarika.conf`; сертификат подключается к ней.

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

## HAProxy-вход

```bash
install -m 644 site/deploy/haproxy.cfg /etc/haproxy/haproxy.cfg
haproxy -c -f /etc/haproxy/haproxy.cfg
systemctl reload haproxy
ss -ltn | grep ':443 '        # только HAProxy
nginx -t && systemctl reload nginx
```

Требования: nginx с `proxy_protocol`/`realip`; HAProxy 2.8. `9444/9445`
слушают только loopback — это trust boundary, локальный root может подделать
PROXY. **no-SNI:** без SNI/с чужим SNI трафик уходит в `default_backend web`
(nginx 8444); TURN-клиенты обязаны слать `turn.myfamily.baikalteam.ru`.
Per-source connection limit: `stick-table ... store conn_cur`, отклонение при

> 30 одновременных TLS-соединений с одного IP. Это защита общего `maxconn`,
> а не rate limit приложения.

## Замечания

- Порт/хост в коде по умолчанию `127.0.0.1:8080`; наружу — только через
  прокси.
- Сайт только читает файлы: `ProtectSystem=strict` без `ReadWritePaths` —
  намеренно (в юните это комментарий).
- Домен и способ деплоя — единственное, что не зафиксировано кодом; смена
  провайдера не трогает приложение.
