# Трассировка: TracerPort

Ядро не зависит от `@opentelemetry/api`; транспорт получает generic-порт.
Атрибуты — **Angarika-имена**, адаптер обязан смапить их на OTel semconv
(`http.request.method`, `http.route`, `http.response.status_code`,
`error.type` и т.д.); готового OTel-адаптера в ядре нет. Пример ниже —
минимальный passthrough, не готовая semconv-интеграция.

```ts
export interface SpanPort {
  setAttribute(name: string, value: string | number | boolean): void;
  end(): void;
}
export interface TracerPort {
  startSpan(name: string, attributes?: TraceAttributes): SpanPort;
}
```

Подключение:

```ts
import { createApp } from '@angarika/core';
import { serve } from '@angarika/node';
import { trace } from '@opentelemetry/api';

const tracer = trace.getTracer('angarika');
const app = createApp({
  tracer: {
    startSpan(name, attributes) {
      const span = tracer.startSpan(name, { attributes });
      return {
        setAttribute: (key, value) => span.setAttribute(key, value),
        end: () => span.end(),
      };
    },
  },
});

serve(app, { port: 3000 });
```

## Что попадает в спан

- имя `http.request`;
- атрибуты старта: `http.method`, `http.route` (шаблон, например
  `/users/:id`; для 404 — `<unmatched>`), `request.id`, `channel`;
- при завершении: `http.status_code`, `http.duration_ms`;
- `error` — только для 5xx (исключение или `http_<status>`); штатные 4xx ошибкой
  спана не считаются;
- `http.duration_ms` — до формирования ответа: для streaming/SSE тело может
  читаться дольше, это не входит в длительность спана;
- ответ всё равно отдаётся по контракту.

Ошибка `startSpan`/`setAttribute`/`end` не ломает запрос; `end()` вызывается
один раз даже если атрибут бросил. Трассировка опциональна: без `tracer`
спаны не создаются.
