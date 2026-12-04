import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listen, type ListenHandle } from '@angarika/backend-node';
import { upgradeWebSockets } from '@angarika/backend-node-ws';
import { createClient } from './frontend/api/generated/client.js';
import { ApiError } from './frontend/api/generated/errors.js';
import { DEMO_TOKEN, createDemoApp } from './backend/app.js';

let handle: ListenHandle;

beforeAll(async () => {
  const app = createDemoApp();
  handle = listen(app, {
    port: 0,
    host: '127.0.0.1',
    shutdownTimeout: 1000,
    upgrade: upgradeWebSockets(app),
  });
  await handle.ready();
});

afterAll(async () => {
  await handle.shutdown({ signal: AbortSignal.timeout(2000) });
});

function client() {
  return createClient({
    baseUrl: `http://127.0.0.1:${String(handle.port)}`,
    headers: { authorization: `Bearer ${DEMO_TOKEN}` },
  });
}

describe('smoke: сгенерированный клиент против живого сервера', () => {
  it('POST создаёт, GET читает, 404 и 400 приходят как ApiError', async () => {
    const api = client();

    const created = await api.postUsers({ name: 'Аня', role: 'member' });
    expect(created.name).toBe('Аня');

    const list = await api.getUsers();
    expect(list.some((user) => user.id === created.id)).toBe(true);

    const one = await api.getUsersId(String(created.id));
    expect(one.id).toBe(created.id);

    await expect(api.getUsersId('9999')).rejects.toBeInstanceOf(ApiError);

    await expect(api.postUsers({ name: '', role: 'member' })).rejects.toMatchObject({
      code: 'validation_error',
    });
  });
});
