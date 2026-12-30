import { Worker } from 'node:worker_threads';

/** Заголовок запроса Flight-payload. */
export const RSC_HEADER = 'x-angarika-rsc';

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
export async function renderRscStream(input: RscRenderInput): Promise<ReadableStream<Uint8Array>> {
  const timeoutMs = input.timeoutMs ?? 15_000;
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      execArgv: ['--conditions=react-server'],
      workerData: input,
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });

    let settled = false;
    const finish = (error: Error | null, value?: Uint8Array): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      if (error !== null) reject(error);
      else if (value !== undefined) resolve(value);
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
  });

  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const { pathToFileURL } = require('node:url');

async function main() {
  const input = workerData;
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
  const stream = await renderToReadableStream(element, {});
  const reader = stream.getReader();
  const chunks = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  parentPort.postMessage({ ok: true, bytes: new Uint8Array(bytes) });
}

main().catch((error) => {
  parentPort.postMessage({
    ok: false,
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
});
`;
