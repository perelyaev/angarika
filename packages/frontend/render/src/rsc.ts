import { Worker } from 'node:worker_threads';
import { RSC_HEADER } from './rsc-header.js';

export { RSC_HEADER };

export interface RscRenderInput {
  readonly pageModulePath: string;
  /** Layout-модули в порядке root → ближайший к странице. */
  readonly layoutModulePaths: readonly string[];
  readonly pathname: string;
  readonly params: Record<string, string>;
  readonly query: Record<string, string | string[]>;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly timeoutMs?: number;
  /** Манифест клиентских ссылок для `renderToReadableStream`. */
  readonly clientManifest?: Readonly<Record<string, unknown>>;
}

interface WorkerSuccess {
  readonly ok: true;
  readonly bytes: Uint8Array;
}

interface WorkerFailure {
  readonly ok: false;
  readonly message: string;
  readonly stack?: string;
}

type WorkerMessage = WorkerSuccess | WorkerFailure;

/**
 * RSC-рендер в отдельном worker'е.
 *
 * Официальный `react-server-dom-webpack/server` требует условие
 * `react-server` на уровне процесса (см. ADR 0012, спайк). Основной процесс
 * использует обычный React для SSR, поэтому Flight собирается в worker'е с
 * `execArgv: ['--conditions=react-server']`.
 */
const IDLE_LIMIT = 2;
const idleWorkers: Worker[] = [];
const activeWorkers = new Set<Worker>();

function createWorker(): Worker {
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    execArgv: ['--conditions=react-server'],
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  });
  // Idle worker не должен удерживать процесс; на время запроса делаем ref.
  worker.unref();
  return worker;
}

function acquireWorker(): Worker {
  return idleWorkers.pop() ?? createWorker();
}

function releaseWorker(worker: Worker): void {
  worker.removeAllListeners('message');
  worker.removeAllListeners('error');
  worker.removeAllListeners('exit');
  worker.unref();
  if (idleWorkers.length < IDLE_LIMIT) idleWorkers.push(worker);
  else void worker.terminate();
}

/**
 * Останавливает простаивающие и активные RSC-worker'ы. Нужен тестам и
 * graceful shutdown; в обычном сервере не вызывается.
 */
export function disposeRscPool(): void {
  for (const worker of idleWorkers.splice(0)) void worker.terminate();
  for (const worker of activeWorkers) void worker.terminate();
  activeWorkers.clear();
}

export async function renderRscStream(input: RscRenderInput): Promise<ReadableStream<Uint8Array>> {
  const timeoutMs = input.timeoutMs ?? 15_000;
  const worker = acquireWorker();
  activeWorkers.add(worker);
  worker.ref();

  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null, value?: Uint8Array): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeWorkers.delete(worker);
      if (error !== null) {
        void worker.terminate();
        reject(error);
        return;
      }
      releaseWorker(worker);
      if (value !== undefined) resolve(value);
      else reject(new Error('RSC worker не вернул payload'));
    };

    const timer = setTimeout(() => {
      finish(new Error(`RSC worker не завершился за ${String(timeoutMs)} мс`));
    }, timeoutMs);

    worker.once('message', (message: WorkerMessage) => {
      if (message.ok) finish(null, message.bytes);
      else {
        finish(
          new Error(
            message.stack === undefined ? message.message : `${message.message}\n${message.stack}`,
          ),
        );
      }
    });
    worker.once('error', (error) => {
      finish(error instanceof Error ? error : new Error(String(error)));
    });
    worker.once('exit', (code) => {
      if (!settled) finish(new Error(`RSC worker завершился с кодом ${String(code)}`));
    });

    worker.postMessage(input);
  });

  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

const WORKER_SOURCE = String.raw`
const { parentPort } = require('node:worker_threads');
const { pathToFileURL } = require('node:url');

async function handle(input) {
  const page = await import(pathToFileURL(input.pageModulePath).href);
  if (typeof page.default !== 'function') {
    throw new Error('RSC: страница не экспортирует default-компонент');
  }

  const headers = new Headers(input.headers);
  const request = new Request(input.url, { headers });
  const context = {
    params: input.params,
    query: input.query,
    headers,
    request,
    signal: request.signal,
  };
  const props = typeof page.data === 'function' ? await page.data(context) : {};
  const { createElement } = await import('react');
  let element = createElement(page.default, props);

  for (let index = input.layoutModulePaths.length - 1; index >= 0; index -= 1) {
    const layout = await import(pathToFileURL(input.layoutModulePaths[index]).href);
    if (typeof layout.default !== 'function') continue;
    element = createElement(layout.default, {
      children: element,
      pathname: input.pathname,
    });
  }

  const { renderToReadableStream } = await import('react-server-dom-webpack/server');
  const stream = await renderToReadableStream(element, input.clientManifest || {});
  const reader = stream.getReader();
  const chunks = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  return new Uint8Array(bytes);
}

parentPort.on('message', (input) => {
  handle(input).then(
    (bytes) => parentPort.postMessage({ ok: true, bytes }),
    (error) => {
      parentPort.postMessage({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    },
  );
});
`;
