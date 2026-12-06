# Runbook: эксплуатация Angarika

## Быстрые проверки

```bash
node scripts/smoke.mjs
node scripts/smoke.mjs https://angarika.ru https://demo.angarika.ru
systemctl is-active haproxy angarika-site angarika-demo
nginx -t
```

## 429-шторм на /contact

Симптом: в логах `"status":429` пачкой, форма «не отправляет».

1. `journalctl -u angarika-site -n 100 --no-pager | grep '"status":429'` —
   смотреть `requestId`, `path`, частоту.
2. Проверить `CONTACT_LIMIT` в `/etc/angarika/site.env`; это per-IP cap
   (30 на проде, дефолт 5). Поднять при всплеске, не отключать форму.
3. Проверить `HAProxy`/nginx: `curl -sk https://angarika.ru/livez`.
4. Отличить атаку от роста: считать 200/429/502 на `/contact` по логам за час.
5. При устойчивом шторме — временно `CONTACT_LIMIT` выше и/или
   honeypot/фильтр, но не «тихий» сброс лимита.

## 502/503 на /contact

- 503 — почта не настроена: `SMTP_HOST`/`SMTP_FROM` в
  `/etc/angarika/site.env`.
- 502 — SMTP отклонил/недоступен: `journalctl -u angarika-site`, проверить
  `mail.angarika.ru:587`, STARTTLS и креды (значения не логировать).
- Письмо не должно теряться молча: 200 = отправлено, иначе ошибка.

## Health

- `/livez` — процесс жив; `/readyz` — приложение готово (site: static/index,
  demo: чтение SQLite).
- Если `livez=200`, `readyz=503` — смотреть диск/static root/SQLite, не
  перезапускать вслепую.
- HAProxy на 443: `systemctl status haproxy`, `haproxy -c -f /etc/haproxy/haproxy.cfg`.

## Backup

- Таймер `angarika-demo-backup.timer` (03:15), артефакты в `/var/backups/angarika`.
- Restore drill: `node scripts/backup-sqlite.mjs <backup> /tmp/restore-check`.
- Без `PRAGMA integrity_check` и чтения таблиц бэкап не считать валидным.

## HAProxy / nginx: откат

Бэкапы конфигов: `/root/*.bak.*`.

1. `systemctl stop haproxy`
2. вернуть `listen 443` в `/etc/nginx/stream.d/sites.conf`;
3. вернуть `listen 127.0.0.1:8444 ssl` в angarika/demo vhost'ах;
4. `nginx -t && systemctl reload nginx`;
5. проверить `https://angarika.ru` и чужой сайт (`poputny.ru`), затем
   `systemctl start haproxy` при необходимости.

## Диск и сертификат

- `df -h /`, `du -sh /var/backups/angarika`, `journalctl --disk-usage`.
- `certbot renew --dry-run`; `systemctl list-timers certbot.timer`.
- Алерты: 429-всплеск, 5xx, `readyz!=200`, диск >80%, истечение cert <14 дней.
