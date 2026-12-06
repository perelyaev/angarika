# Metrics: Prometheus без зависимостей

## Решения

- Формат — **Prometheus text exposition 0.0.4**, отдаётся отдельным
  loopback-listener'ом (`127.0.0.1:9464`), не через публичный nginx.
  Публичный `/metrics` — утечка топологии и лишняя нагрузка.
- Нулевые зависимости: свой реестр счётчиков/гистограмм, как требует
  контракт пакета.
- **Не метим `path` сырым URL**: кардинальность взрывается на
  `/users/123`. Если появится шаблон роута — только он; до этого
  `method`+`status`.
- Гистограмма длительности — фиксированные bucket'ы:
  `5,10,25,50,100,250,500,1000,2500,5000` мс.
- `build_info{version}` — gauge 1, чтобы алерты знали версию.

## Метрики v1

```
angarika_http_requests_total{method,status}
angarika_http_request_duration_ms_bucket{le}
angarika_http_request_duration_ms_sum
angarika_http_request_duration_ms_count
angarika_contact_messages_total{result}
angarika_build_info{version} 1
```

`angarika_ws_connections_active` — v1.x: нужен provider-API транспорта,
в 1.0 не обещаем.

## Контракт интеграции

- Реестр живёт в отдельном пакете; включается по образцу логгера:
  `createApp({ metrics })`. По умолчанию `nullMetrics` — выключено значит
  бесплатно, без ветвлений в горячем пути.
- Инкремент — рядом с существующей записью `request` в ядре, где уже есть
  `status`, `durationMs`, `channel`; отдельного middleware нет.
- `durationMs` — время до возврата `Response`, **не** до конца стриминга:
  статика и большие тела не должны искажать p95.
- `ws_connections_active` берётся из `handle.stats().states.ws` на скрейпе,
  не счётчиками upgrade/close.
- `/livez`, `/readyz` и транспортные отказы (413/431) в HTTP-метрики
  **не входят**.
- `angarika_contact_messages_total{result="sent"|"honeypot"|"error"}` —
  отдельный счётчик в контакт-хендлере: `method+status` не отличает письмо
  от создания пользователя.

## readyz и алерты

`/readyz` не считается приложением: источник для алерта —
**blackbox_exporter** (`probe_success` по `http://127.0.0.1:8080/readyz` и
`:8790/readyz`) или внешний uptime-чек. Метрик-эндпоинт остаётся дешёвым и
не зависит от SQLite/диска.

## Compose

Loopback-listener внутри контейнера недоступен Prometheus на хосте.
Для v1.0 метрики — только systemd-деплой; для compose нужен
`METRICS_HOST` (default `127.0.0.1`) и публикация только на host-loopback.
Это отдельное решение, не «просто publish 9464».
