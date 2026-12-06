# Бенч: overhead метрик на горячем пути

Сценарий: `app.handle` с `GET /x`, 200 000 итераций после прогрева, Node 24,
один процесс. `bench/src/metrics-overhead.ts`.

## До оптимизации

Строковый ключ `{method,status,channel}` + `Map<string>` + шаблон на каждый
запрос:

```
without metrics: 2948 ns/op
with metrics:    3844 ns/op
```

**+896 ns/op (~30%)** — выше порога 5%, задача принята.

## После

Числовые счётчики: method/channel интернируются в индексы, ключ
`(methodIdx*1024 + channelIdx)*1024 + status`; строки строятся только в
`render()`.

```
without metrics: 2619 ns/op
with metrics:    2614 ns/op
```

Overhead в пределах шума (<1%), экспозиция Prometheus не изменилась
(golden-тест render). Выигрыш относительно прежней реализации — **~23%
времени запроса** при включённых метриках.
