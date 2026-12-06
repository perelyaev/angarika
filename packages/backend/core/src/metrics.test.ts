import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { RequestMetricsPort } from './metrics.js';

describe('RequestMetricsPort', () => {
  it('вызывается даже без логгера', async () => {
    const entries: number[] = [];
    const metrics: RequestMetricsPort = {
      recordRequest(status) {
        entries.push(status);
      },
    };
    const app = createApp({ metrics })
      .get('/ok', () => 'ok')
      .get('/bad', () => {
        throw new Error('boom');
      });

    await app.fetch(new Request('http://localhost/ok'));
    await app.fetch(new Request('http://localhost/bad'));

    expect(entries).toEqual([200, 500]);
  });
});
