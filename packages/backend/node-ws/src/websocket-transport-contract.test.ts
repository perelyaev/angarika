import { afterEach } from 'vitest';
import WebSocket from 'ws';
import { MemoryTransport } from '@angarika/testing';
import { serve, type ListenHandle } from '@angarika/node';
import { websocket } from './index.js';
import { describeWebSocketTransportContract, type WsConnectionLike } from './testing/index.js';

const handles: ListenHandle[] = [];
const clients: WebSocket[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.terminate();
  await Promise.all(
    handles.splice(0).map((handle) => handle.shutdown({ signal: AbortSignal.timeout(1000) })),
  );
});

describeWebSocketTransportContract('websocket() (реальный сервер)', async (app) => {
  const handle = serve(app, {
    port: 0,
    host: '127.0.0.1',
    shutdownTimeout: 500,
    ...websocket(app),
  });
  handles.push(handle);
  await handle.ready();
  const base = `ws://127.0.0.1:${String(handle.port)}`;

  return {
    connect: (path) => openClient(`${base}${path}`),
    close: async () => {
      const index = handles.indexOf(handle);
      if (index !== -1) handles.splice(index, 1);
      await handle.shutdown({ signal: AbortSignal.timeout(1000) });
    },
  };
});

describeWebSocketTransportContract('MemoryTransport', (app) => {
  const transport = new MemoryTransport(app);

  return {
    connect: async (path): Promise<WsConnectionLike> => {
      const result = await transport.upgrade(new Request(`http://localhost${path}`));
      if (result.decision.type !== 'accept' || result.socket === undefined) {
        const status = result.decision.type === 'reject' ? result.decision.response.status : 0;
        throw new Error(`upgrade rejected: ${String(status)}`);
      }

      const socket = result.socket;
      const received: (string | Uint8Array)[] = [];
      let cursor = 0;
      let closedResolve: (value: { code: number; reason: string }) => void = () => undefined;
      const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        closedResolve = resolve;
      });

      socket.onClose((code, reason) => {
        closedResolve({ code, reason });
      });

      return {
        send: (data) => {
          const before = socket.sent.length;
          cursor = Math.max(cursor, before);
          socket.emitMessage(data);
          return Promise.resolve();
        },
        nextMessage: async () => {
          const deadline = Date.now() + 5_000;
          for (;;) {
            if (socket.sent.length > cursor) {
              const message = socket.sent[cursor];
              cursor += 1;
              if (message !== undefined) received.push(message);
              if (message !== undefined) return message;
            }
            if (Date.now() > deadline) throw new Error('WS contract: сообщение не пришло за 5 с');
            await new Promise((resolve) => setTimeout(resolve, 2));
          }
        },
        close: (code = 1000, reason = '') => {
          socket.close(code, reason);
          return Promise.resolve();
        },
        closed,
      };
    },
  };
});

function openClient(url: string): Promise<WsConnectionLike> {
  return new Promise((resolve, reject) => {
    const client = new WebSocket(url);
    clients.push(client);

    const queue: (string | Uint8Array)[] = [];
    const waiters: ((value: string | Uint8Array) => void)[] = [];
    let closedResolve: (value: { code: number; reason: string }) => void = () => undefined;
    const closed = new Promise<{ code: number; reason: string }>((promiseResolve) => {
      closedResolve = promiseResolve;
    });

    let settled = false;
    client.on('unexpected-response', (_request, response) => {
      if (settled) return;
      settled = true;
      reject(new Error(`upgrade rejected: ${String(response.statusCode)}`));
    });
    client.on('error', (error: Error) => {
      if (settled) return;
      settled = true;
      reject(new Error(`upgrade rejected: ${error.message}`));
    });
    client.on('open', () => {
      if (settled) return;
      settled = true;
      resolve({
        send: (data) => {
          client.send(data);
          return Promise.resolve();
        },
        nextMessage: () =>
          new Promise<string | Uint8Array>((messageResolve) => {
            const pending = queue.shift();
            if (pending !== undefined) messageResolve(pending);
            else waiters.push(messageResolve);
          }),
        close: (code = 1000, reason = '') => {
          client.close(code, reason);
          return Promise.resolve();
        },
        closed,
      });
    });
    client.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
      const value = isBinary ? toBytes(data) : toText(data);
      const waiter = waiters.shift();
      if (waiter !== undefined) waiter(value);
      else queue.push(value);
    });
    client.on('close', (code: number, reason: Buffer) => {
      closedResolve({ code, reason: reason.toString() });
    });
  });
}

function toBytes(data: WebSocket.RawData): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  return new Uint8Array(data as ArrayBufferLike);
}

function toText(data: WebSocket.RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString();
  return Buffer.from(data as ArrayBufferLike).toString();
}
