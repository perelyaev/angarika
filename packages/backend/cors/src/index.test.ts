import { describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import { installCors } from './index.js';

describe('cors', () => {
  it('preflight отдаёт заголовки и 204', async () => {
    const app = installCors(createApp(), {
      origins: ['https://example.com'],
      methods: ['GET', 'POST'],
      allowedHeaders: ['content-type'],
      credentials: true,
    });

    const response = await app.fetch(
      new Request('http://localhost/api', {
        method: 'OPTIONS',
        headers: {
          origin: 'https://example.com',
          'access-control-request-method': 'POST',
        },
      }),
    );

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://example.com');
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
    expect(response.headers.get('access-control-allow-methods')).toBe('GET, POST');
  });

  it('обычный ответ получает allow-origin', async () => {
    const app = installCors(
      createApp().get('/api', () => 'ok'),
      {
        origins: ['https://example.com'],
      },
    );

    const response = await app.fetch(
      new Request('http://localhost/api', { headers: { origin: 'https://example.com' } }),
    );

    expect(response.headers.get('access-control-allow-origin')).toBe('https://example.com');
    expect(response.headers.get('vary')).toBe('Origin');
  });

  it('чужой origin не получает allow-origin', async () => {
    const app = installCors(
      createApp().get('/api', () => 'ok'),
      {
        origins: ['https://example.com'],
      },
    );

    const response = await app.fetch(
      new Request('http://localhost/api', { headers: { origin: 'https://evil.example' } }),
    );

    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
});
