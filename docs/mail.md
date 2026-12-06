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
- **Rspamd 3.8** + Redis — спам-фильтр (milter `127.0.0.1:11332`):
  GTUBE-письмо отклоняется `554 5.7.1 Gtube pattern`, обычное проходит;
  пороги: `add_header = 6`, `reject = 15`;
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

## Заголовки и лимиты в SmtpMail

- **Subject**: не-ASCII кодируется по RFC 2047 (`=?UTF-8?B?…?=`), длинная
  тема режется на encoded-words и складывается через `CRLF + пробел`; ASCII
  складывается по 78 байтам. Получатель видит исходную тему.
- **SIZE**: если EHLO объявил `SIZE N`, сообщение проверяется до `MAIL FROM`
  и `DATA`; превышение — `SmtpError` с лимитом сервера, а не 552 после
  потраченного соединения. Если сервер **не объявил** SIZE, проверка
  пропускается — отправка идёт как раньше.
- **requireTls** по умолчанию **true** с 0.11.0: сервер без STARTTLS
  отклоняется до `MAIL FROM`. Для SMTP в доверенной сети без TLS —
  `requireTls: false` (одна строка миграции).
- **requireTls: false + AUTH**: предупреждение, что `AUTH PLAIN` уйдёт в
  открытом виде (по умолчанию `process.emitWarning`, в тестах — `onWarning`).

Пароль сгенерирован, в репозиторий и чат не попадает. Смена:
`doveadm pw -s SHA512-CRYPT -p '<new>'` → строка в `/etc/dovecot/users`.

## Бэкап

`mail-backup.timer` — ежедневно 03:30 MSK: `tar.gz` в
`/var/backups/mail/`, хранение 7 дней. Бэкапится только `/var/mail/vhosts`
(не конфигурация и не сайт).

Сайт: `site-backup.timer` — ежедневно 03:00 MSK, `tar.gz` в
`/var/backups/site/` (static, dist, nginx/systemd-конфиги), хранение 14 дней.

## Спам

Rspamd подключён милтером до OpenDKIM: проверка → подпись. Заголовки
`X-Spamd-Result` добавляются при score ≥ 6, отклонение — ≥ 15. Обучение
(learn) не настроено; при необходимости — `rspamc learn_spam` и порог.

## Ограничения

- Исходящий 25 у FirstVDS открыт — relay не нужен; при смене хостера
  проверить снова.
- Спам-фильтра (Rspamd/SpamAssassin) нет — следующий шаг, если ящик начнёт
  получать спам.
- DMARC `p=none` — мониторинг; после накопления отчётов можно
  `p=quarantine`.
- Вебмейла нет; доступ через IMAP-клиент.
- MTA-STS/TLS-RPT не настроены.
