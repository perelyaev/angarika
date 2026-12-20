import { afterEach } from 'vitest';
import { serve, type ListenHandle } from './index.js';
import { describeHttpTransportContract } from './testing/index.js';

const handles: ListenHandle[] = [];

afterEach(async () => {
  await Promise.all(
    handles.splice(0).map((handle) => handle.shutdown({ signal: AbortSignal.timeout(1000) })),
  );
});

describeHttpTransportContract('app.fetch (in-process)', (app) => ({
  request: (path, init) => app.fetch(new Request(new URL(path, 'http://localhost'), init)),
}));

describeHttpTransportContract('serve (реальный сервер)', async (app) => {
  const handle = serve(app, { port: 0, host: '127.0.0.1', shutdownTimeout: 500 });
  handles.push(handle);
  await handle.ready();
  const base = `http://127.0.0.1:${String(handle.port)}`;

  return {
    request: (path, init) => fetch(new URL(path, base), init),
    close: async () => {
      const index = handles.indexOf(handle);
      if (index !== -1) handles.splice(index, 1);
      await handle.shutdown({ signal: AbortSignal.timeout(1000) });
    },
  };
});
