# SQLite backup и restore-drill

Демо — единственное состояние на сервере: `demo/.data/demo.sqlite` (WAL).
Копировать живой файл через `cp` нельзя. Используем `VACUUM INTO` и сразу
проверяем восстановление.

## Backup

```bash
node scripts/backup-sqlite.mjs /srv/angarika/backend/demo/.data/demo.sqlite \
  /var/backups/angarika
```

Скрипт:

1. делает консистентный снимок `VACUUM INTO`;
2. открывает копию read-only;
3. проверяет `PRAGMA integrity_check = ok`;
4. читает `sqlite_master`.

Любой шаг упал → backup не считается созданным (ненулевой exit).

## Restore drill

Не реже раза в квартал, на копии каталога:

```bash
cp /var/backups/angarika/backup-*.sqlite /tmp/restore.sqlite
node scripts/backup-sqlite.mjs /tmp/restore.sqlite /tmp/restore-check
```

Дополнительно поднять приложение на восстановленной копии и проверить
`/readyz` = 200 и одну операцию чтения. Без этого restore не считается
проверенным.

Пути задаются переменными окружения приложения, а не общим `DEMO_DATA_DIR`:

- demo: `BILLING_DB` (по умолчанию `.data/billing.sqlite`) и
  `BILLING_QUEUE_DB` (`.data/billing-queue.sqlite`); остальное состояние —
  в памяти;
- docs-site: `ANGARIKA_ADMIN_DB` (по умолчанию `data/admin.sqlite`) для админки
  и путь к контентной базе.

```bash
BILLING_DB=/tmp/restore-data/billing.sqlite \
BILLING_QUEUE_DB=/tmp/restore-data/billing-queue.sqlite \
PORT=8790 node dist/backend/server.js &
curl -fsS http://127.0.0.1:8790/readyz   # {"ok":true,"ready":true}
```

`/readyz` отвечает 200, только когда `readyCheck` приложения прошёл; `/livez`
проверяет только живость процесса. `/health` в demo нет — это не ошибка
восстановления.

## Расписание

systemd timer (пример):

```ini
[Unit]
Description=Angarika demo SQLite backup

[Service]
Type=oneshot
User=angarika
ExecStart=/opt/node24/bin/node /srv/angarika/backend/scripts/backup-sqlite.mjs /srv/angarika/backend/demo/.data/demo.sqlite /var/backups/angarika
ReadWritePaths=/srv/angarika/backend/demo/.data /var/backups/angarika
```

```ini
[Unit]
Description=Daily Angarika demo backup

[Timer]
OnCalendar=*-*-* 03:15:00
Persistent=true

[Install]
WantedBy=timers.target
```

Проверка: `systemctl list-timers angarika-demo-backup.timer`, затем вручную
`systemctl start angarika-demo-backup.service` и проверить свежий файл.
