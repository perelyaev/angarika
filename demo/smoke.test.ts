import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { listen, type ListenHandle } from '@angarika/backend-node';
import { upgradeWebSockets } from '@angarika/backend-node-ws';
import { createClient } from './frontend/api/generated/client.js';
import { ApiError } from './frontend/api/generated/errors.js';
import { connectWsChat } from './frontend/api/generated/ws.js';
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

  it('WS: connectWsChat с фабрикой сокета получает WsChatOutbound', async () => {
    const received: { from: string; text: string }[] = [];

    function factory(url: string): {
      send(data: string): void;
      close(code?: number, reason?: string): void;
      onMessage(handler: (data: string) => void): void;
      onClose(handler: (code: number, reason: string) => void): void;
    } {
      const socket = new WebSocket(url);
      const queue: string[] = [];

      socket.on('open', () => {
        for (const message of queue) socket.send(message);
        queue.length = 0;
      });

      return {
        send(data: string): void {
          if (socket.readyState === WebSocket.OPEN) socket.send(data);
          else queue.push(data);
        },
        close(code?: number, reason?: string): void {
          socket.close(code, reason);
        },
        onMessage(handler: (data: string) => void): void {
          socket.on('message', (data: WebSocket.RawData) => {
            const buffer = Array.isArray(data)
              ? Buffer.concat(data)
              : Buffer.isBuffer(data)
                ? data
                : Buffer.from(data);
            handler(buffer.toString('utf8'));
          });
        },
        onClose(handler: (code: number, reason: string) => void): void {
          socket.on('close', (code, reason) => {
            handler(code, reason.toString());
          });
        },
      };
    }

    const connection = connectWsChat(`ws://127.0.0.1:${String(handle.port)}/chat`, factory, {
      onMessage: (message) => {
        received.push(message);
      },
    });

    connection.send({ text: 'привет' });

    await new Promise((resolve) => setTimeout(resolve, 150));
    connection.close();

    expect(received).toEqual([{ from: 'demo', text: 'привет' }]);
  });
});
