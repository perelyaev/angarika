# Трассировка: TracerPort

Ядро не зависит от `@opentelemetry/api`; транспорт получает generic-порт:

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
- атрибуты старта: `http.method`, `http.route`, `request.id`, `channel`;
- при завершении: `http.status_code`, `http.duration_ms`;
- при исключении: `error` с сообщением; ответ всё равно отдаётся по контракту.

Ошибка `startSpan`/`setAttribute`/`end` не ломает запрос. Трассировка
опциональна: без `tracer` спаны не создаются.
