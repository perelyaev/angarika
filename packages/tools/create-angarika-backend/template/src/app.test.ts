import { describe, expect, it } from 'vitest';
import { app } from './app.js';

describe('{{name}}', () => {
  it('отвечает на health', async () => {
    const response = await app.fetch(new Request('http://localhost/health'));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });
});
