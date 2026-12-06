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
angarika_ws_connections_active
angarika_build_info{version} 1
```

## Алерты

- `429` на `/contact` > N/5m — шторм/атака, см. runbook;
- `5xx` > N/5m — почта/SQLite/приложение;
- `readyz != 200` — снимать с балансировки;
- диск > 80%, TLS < 14 дней — инфраструктурные.

## Границы

- In-memory registry; при рестарте метрики сбрасываются — это норма для
  single-node v1.0.
- Multi-process aggregation — v1.x вместе с Redis.
