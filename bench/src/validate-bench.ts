import type { RequestLike, StandardSchemaV1 } from '@angarika/core';
import { createApp } from '@angarika/core';

/**
 * Бенч цены валидации: app.handle() end-to-end, без HTTP-парсинга
 * (MemoryTransport/ядро). Доля валидации — от нашего пайплайна, не от
 * полного пути байта в проде (docs/bench-validation.md).
 */

const ITERATIONS = 2000;
const WARMUP = 200;

/** Схема как в проде: проверяет вложенность, иначе цена на 10 КБ занижена. */
const schema: StandardSchemaV1 = {
  '~standard': {
    version: 1,
    vendor: 'bench',
    validate(value: unknown) {
      if (typeof value !== 'object' || value === null) {
        return { issues: [{ message: 'ожидался объект' }] };
      }

      const record = value as Record<string, unknown>;
      if (typeof record.name !== 'string') {
        return { issues: [{ message: 'name: string' }] };
      }

      const items = record.items;
      if (items !== undefined) {
        if (!Array.isArray(items)) return { issues: [{ message: 'items: array' }] };

        for (const item of items) {
          if (typeof item !== 'object' || item === null) {
            return { issues: [{ message: 'item: object' }] };
          }

          const entry = item as Record<string, unknown>;
          if (typeof entry.id !== 'number') {
            return { issues: [{ message: 'item.id: number' }] };
          }

          const tags = entry.tags;
          if (!Array.isArray(tags) || !tags.every((tag) => typeof tag === 'string')) {
            return { issues: [{ message: 'item.tags: string[]' }] };
          }
        }
      }

      return { value };
    },
  },
};

const SMALL = JSON.stringify({ name: 'Аня' });
const INVALID = JSON.stringify({ name: 42 });
const items = Array.from({ length: 50 }, (_, index) => ({
  id: index,
  tags: ['alpha', 'beta', 'gamma'],
  text: 'x'.repeat(150),
}));
const MEDIUM = JSON.stringify({ name: 'Аня', items });

function request(path: string, body: string): RequestLike {
  return {
    url: `http://bench.local${path}`,
    pathname: path,
    method: 'POST',
    headers: {
      get: (name: string): string | null =>
        name.toLowerCase() === 'content-type' ? 'application/json' : null,
      has: (name: string): boolean => name.toLowerCase() === 'content-type',
    },
    text: () => Promise.resolve(body),
  };
}

type App = ReturnType<typeof createApp>;

async function measure(
  app: App,
  path: string,
  body: string,
  iterations: number,
): Promise<{ p50: number; p99: number; status: number }> {
  const samples: number[] = [];
  let status = 0;

  for (let index = 0; index < iterations; index += 1) {
    const started = performance.now();
    // Новый Request на итерацию: иначе кэш body в RequestLike превращает
    // замер в «тёплый» путь и скрывает реальную стоимость разбора.
    const response = await app.handle(request(path, body));
    samples.push(performance.now() - started);
    if (status !== 0 && response.status !== status) {
      throw new Error(
        `validate-bench: статус меняется (${String(status)} → ${String(response.status)})`,
      );
    }
    status = response.status;
  }

  samples.sort((a, b) => a - b);

  return { p50: percentile(samples, 0.5) * 1000, p99: percentile(samples, 0.99) * 1000, status };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted[middle] ?? 0;
}

function percentile(sorted: number[], fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

const app = createApp()
  .post('/without', () => ({ ok: true }))
  .post('/with', { body: schema, handler: () => ({ ok: true }) });

const scenarios = [
  { label: '100 B без валидации', path: '/without', body: SMALL },
  { label: '100 B с валидацией', path: '/with', body: SMALL },
  { label: '100 B невалидный', path: '/with', body: INVALID },
  { label: '10 KB без валидации', path: '/without', body: MEDIUM },
  { label: '10 KB с валидацией', path: '/with', body: MEDIUM },
];

console.log('| сценарий | p50, µs | p99, µs | ops/s (p50) | статус |');
console.log('| --- | ---: | ---: | ---: | ---: |');

// Прогрев всех сценариев до замеров: иначе первый сценарий платит за JIT.
for (const scenario of scenarios) {
  for (let index = 0; index < WARMUP; index += 1) {
    await app.handle(request(scenario.path, scenario.body));
  }
}

const results = new Map<string, { p50: number; p99: number; status: number }>();

for (const scenario of scenarios) {
  // Последовательно: параллельные прогоны конкурируют за event loop и
  // раздувают p50 (проверено — этим и был вызван ложный 181 µs).
  const runs: { p50: number; p99: number; status: number }[] = [];
  for (let run = 0; run < 3; run += 1) {
    runs.push(await measure(app, scenario.path, scenario.body, ITERATIONS));
  }

  const result = {
    p50: median(runs.map((run) => run.p50)),
    p99: median(runs.map((run) => run.p99)),
    status: runs[0]?.status ?? 0,
  };
  results.set(scenario.label, result);

  console.log(
    `| ${scenario.label} | ${result.p50.toFixed(1)} | ${result.p99.toFixed(1)} | ${Math.round(1_000_000 / result.p50).toLocaleString('en-US')} | ${String(result.status)} |`,
  );
}

const smallWithout = results.get('100 B без валидации');
const smallWith = results.get('100 B с валидацией');
const invalid = results.get('100 B невалидный');
const mediumWithout = results.get('10 KB без валидации');
const mediumWith = results.get('10 KB с валидацией');

if (smallWithout && smallWith) {
  const share = ((smallWith.p50 - smallWithout.p50) / smallWith.p50) * 100;
  console.log(`\nдоля валидации (100 B): ${share.toFixed(1)}% p50`);
}

if (mediumWithout && mediumWith) {
  const share = ((mediumWith.p50 - mediumWithout.p50) / mediumWith.p50) * 100;
  console.log(`доля валидации (10 KB): ${share.toFixed(1)}% p50`);
}

if (invalid && smallWith) {
  const share = ((smallWith.p50 - invalid.p50) / smallWith.p50) * 100;
  console.log(`ранний отказ дешевле полного запроса на: ${share.toFixed(1)}% p50`);
}
