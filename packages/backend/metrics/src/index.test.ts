import { describe, expect, it } from 'vitest';
import { Metrics } from './index.js';

describe('Metrics', () => {
  it('рендерит счётчик и гистограмму детерминированно', () => {
    const metrics = new Metrics();
    metrics.recordRequest(200, 3, 'http');
    metrics.recordRequest(429, 30, 'http');

    const first = metrics.render();
    const second = metrics.render();

    expect(first).toBe(second);
    expect(first).toContain(
      'angarika_http_requests_total{method="http",status="200",channel="http"} 1',
    );
    expect(first).toContain(
      'angarika_http_requests_total{method="http",status="429",channel="http"} 1',
    );
    expect(first).toContain('angarika_http_request_duration_ms_count 2');
    expect(first).toContain('angarika_http_request_duration_ms_bucket{le="+Inf"} 2');
  });
});
