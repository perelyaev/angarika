import { createApp } from '@angarika/backend-core';
import { Metrics } from '@angarika/backend-metrics';

const _app = createApp().get('/x', () => 'ok');

function request(): Parameters<typeof _app.handle>[0] {
  return {
    url: 'http://localhost/x',
    method: 'GET',
    pathname: '/x',
    headers: { get: () => null, has: () => false },
    text: () => Promise.resolve(''),
  };
}

async function bench(label: string, metric: Metrics | undefined): Promise<void> {
  const runApp = createApp({ ...(metric === undefined ? {} : { metrics: metric }) }).get(
    '/x',
    () => 'ok',
  );
  const n = 200_000;
  for (let i = 0; i < 10_000; i += 1) await runApp.handle(request());
  const start = process.hrtime.bigint();
  for (let i = 0; i < n; i += 1) await runApp.handle(request());
  const ns = Number(process.hrtime.bigint() - start) / n;
  console.log(`${label}: ${ns.toFixed(0)} ns/op`);
}

await bench('without metrics', undefined);
await bench('with metrics', new Metrics('test'));
