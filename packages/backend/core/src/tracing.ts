/**
 * Хук трассировки: транспорт/адаптер OpenTelemetry реализует порт поверх
 * своего tracer'а. Ядро не зависит от @opentelemetry/api.
 */
export type TraceAttributes = Readonly<Record<string, string | number | boolean>>;

export interface SpanPort {
  setAttribute(name: string, value: string | number | boolean): void;
  end(): void;
}

export interface TracerPort {
  /** Имя спана — стабильное, например `http.request`. */
  startSpan(name: string, attributes?: TraceAttributes): SpanPort;
}
