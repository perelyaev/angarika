/** Метрики запросов: hook вызывается там же, где пишется request-лог. */
export interface RequestMetricsPort {
  recordRequest(status: number, durationMs: number, channel: string, method: string): void;
  /** Контактная форма: sent / honeypot / error. */
  recordContact?(result: 'sent' | 'honeypot' | 'error'): void;
}
