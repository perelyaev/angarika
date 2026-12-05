# Почта angarika.ru (собственный сервер)

## DNS

| Тип   | Имя               | Значение                                                                  |
| ----- | ----------------- | ------------------------------------------------------------------------- |
| `A`   | `mail`            | `155.212.172.13`                                                          |
| `MX`  | `@`               | `mail.angarika.ru` (10)                                                   |
| `TXT` | `@`               | `v=spf1 mx ~all`                                                          |
| `TXT` | `mail._domainkey` | `v=DKIM1; h=sha256; k=rsa; p=…` (селектор `mail`)                         |
| `TXT` | `_dmarc`          | `v=DMARC1; p=none; rua=mailto:info@angarika.ru; adkim=r; aspf=r; pct=100` |

PTR `155.212.172.13 → mail.angarika.ru` (FirstVDS).

## Сервер

`mail.angarika.ru` (тот же VPS, `155.212.172.13`):

- **Postfix** — SMTP 25 (MX), submission 587 (STARTTLS + AUTH), TLS с
  сертификатом Let's Encrypt; открытого релея нет;
- **Dovecot** — IMAP 993 (SSL), LMTP для доставки в Maildir; виртуальный
  ящик `info@angarika.ru` (`/var/mail/vhosts/angarika.ru/info`);
- **OpenDKIM** — подпись исходящих (`d=angarika.ru, s=mail`), проверка
  входящих;
- TLS ≥1.2, `smtpd_tls_mandatory_ciphers = high`;
- DNS/PTR/SPF/DKIM/DMARC проверены публичным верификатором Port25:
  **SPF pass, DKIM pass**.

## Клиент

```
IMAP  mail.angarika.ru:993  SSL/TLS
SMTP  mail.angarika.ru:587  STARTTLS
Логин info@angarika.ru
Пароль /root/mail-info-password (600)
```

Пароль сгенерирован, в репозиторий и чат не попадает. Смена:
`doveadm pw -s SHA512-CRYPT -p '<new>'` → строка в `/etc/dovecot/users`.

## Бэкап

`mail-backup.timer` — ежедневно 03:30 MSK: `tar.gz` в
`/var/backups/mail/`, хранение 7 дней. Бэкапится только `/var/mail/vhosts`
(не конфигурация и не сайт).

## Ограничения

- Исходящий 25 у FirstVDS открыт — relay не нужен; при смене хостера
  проверить снова.
- Спам-фильтра (Rspamd/SpamAssassin) нет — следующий шаг, если ящик начнёт
  получать спам.
- DMARC `p=none` — мониторинг; после накопления отчётов можно
  `p=quarantine`.
- Вебмейла нет; доступ через IMAP-клиент.
- MTA-STS/TLS-RPT не настроены.
