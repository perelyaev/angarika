import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { installCors } from './cors.js';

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
    expect(response.headers.get('vary')).toBe('Origin');
  });

  it('OPTIONS /* не делает неизвестные пути существующими для 405', async () => {
    const app = installCors(
      createApp().get('/api', () => 'ok'),
      { origins: ['*'] },
    );

    const missing = await app.fetch(new Request('http://localhost/nope', { method: 'POST' }));
    expect(missing.status).toBe(404);

    const wrong = await app.fetch(new Request('http://localhost/api', { method: 'POST' }));
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get('allow')).toContain('OPTIONS');
  });
});
