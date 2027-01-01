#!/usr/bin/env node
/**
 * Браузерный e2e RSC-границы.
 *
 * Поднимает временный сайт: `createPageHandler({ rsc: true })`, страницы с
 * `'use client'`, клиентский бандл и router. Затем открывает Edge/Chrome через
 * CDP и проверяет, что переход по ссылке идёт Flight-потоком, клиентский
 * компонент рендерится из client reference и остаётся интерактивным.
 *
 * Запуск: pnpm --filter @angarika/render build && node scripts/e2e-rsc.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/microsoft-edge',
  '/usr/bin/google-chrome',
];

const cleanups = [];

function cleanup() {
  for (const fn of cleanups.reverse()) {
    try {
      fn();
    } catch {
      // cleanup не должен скрывать исходную ошибку
    }
  }
}

process.on('exit', cleanup);

class Cdp {
  #socket;
  #nextId = 1;
  #pending = new Map();

  static async connect(url) {
    const client = new Cdp();
    await client.#open(url);
    return client;
  }

  #open(url) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      this.#socket = socket;
      const timer = setTimeout(() => reject(new Error('CDP: таймаут подключения')), 10_000);
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('CDP: ошибка WebSocket'));
      });
      socket.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data));
        if (typeof message.id !== 'number') return;
        const pending = this.#pending.get(message.id);
        if (pending === undefined) return;
        this.#pending.delete(message.id);
        if (message.error !== undefined) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result ?? {});
      });
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.#nextId;
    this.#nextId += 1;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      const payload = { id, method, params };
      if (sessionId !== undefined) payload.sessionId = sessionId;
      this.#socket.send(JSON.stringify(payload));
    });
  }

  close() {
    this.#socket.close();
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => {
        if (address === null || typeof address === 'string') reject(new Error('нет порта'));
        else resolve(address.port);
      });
    });
  });
}

async function waitForHttp(url) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // сервер ещё стартует
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`e2e: ${url} не ответил`);
}

function writeProject(root) {
  const app = join(root, 'app');
  mkdirSync(join(app, 'other'), { recursive: true });
  writeFileSync(
    join(app, 'layout.tsx'),
    `import { createElement } from 'react';\n` +
      `export default function Layout({ children }) {\n` +
      `  return createElement('html', null,\n` +
      `    createElement('body', null,\n` +
      `      createElement('div', { id: 'app' }, children),\n` +
      `      createElement('script', { type: 'module', src: '/entry.js' })));\n` +
      `}\n`,
  );
  writeFileSync(
    join(app, 'page.tsx'),
    `import { createElement } from 'react';\n` +
      `export default function Page() {\n` +
      `  return createElement('main', null, createElement('a', { href: '/other' }, 'go'));\n` +
      `}\n`,
  );
  writeFileSync(
    join(app, 'other/page.tsx'),
    `import { createElement } from 'react';\n` +
      `import Counter from '../counter.js';\n` +
      `export default function Page() {\n` +
      `  return createElement('main', null, createElement(Counter));\n` +
      `}\n`,
  );
  writeFileSync(
    join(app, 'counter.tsx'),
    `'use client';\n` +
      `import { createElement, useState } from 'react';\n` +
      `export default function Counter() {\n` +
      `  const [n, setN] = useState(2);\n` +
      `  return createElement('button', { onClick: () => setN(n + 1) }, 'counter:' + String(n));\n` +
      `}\n`,
  );
  writeFileSync(
    join(root, 'entry.ts'),
    `import { mountRscNavigation } from '@angarika/render/rsc-client';\n` +
      `mountRscNavigation({ container: '#app', clientModules: { counter: '/client/counter.js' } });\n`,
  );
}

async function buildSite(root) {
  const { buildPages } = await import('@angarika/render/build-pages');
  const app = join(root, 'app');
  const pagesDir = join(root, 'pages');
  const publicDir = join(root, 'public');
  const pages = [
    { route: '/', file: 'app/page.tsx' },
    { route: '/other', file: 'app/other/page.tsx' },
  ];
  await buildPages({
    root: app,
    buildDir: pagesDir,
    clientDir: join(publicDir, 'client'),
    pages,
  });
  await build({
    entryPoints: { entry: join(root, 'entry.ts'), 'client/counter': join(app, 'counter.tsx') },
    outdir: publicDir,
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    absWorkingDir: root,
    logLevel: 'silent',
  });
  return { pages, pagesDir, publicDir };
}

function startServer(root, pages, pagesDir, publicDir) {
  return import('@angarika/render').then(async ({ createPageHandler }) => {
    const handler = createPageHandler({
      root: join(root, 'app'),
      buildDir: pagesDir,
      pages,
      rsc: true,
      rscSkipRootLayout: true,
    });
    const server = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (
        url.pathname.startsWith('/client/') ||
        url.pathname === '/entry.js' ||
        url.pathname.includes('chunk-') ||
        url.pathname.includes('client.browser-')
      ) {
        try {
          const body = readFileSync(join(publicDir, url.pathname));
          response.writeHead(200, {
            'content-type': url.pathname.endsWith('.js')
              ? 'text/javascript; charset=utf-8'
              : 'application/octet-stream',
          });
          response.end(body);
        } catch {
          response.writeHead(404);
          response.end('not found');
        }
        return;
      }
      const rendered = await handler(
        new Request(`http://127.0.0.1${request.url}`, {
          method: request.method,
          headers: request.headers,
        }),
      );
      response.writeHead(rendered.status, Object.fromEntries(rendered.headers));
      response.end(Buffer.from(await rendered.arrayBuffer()));
    });
    const port = await freePort();
    await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
    cleanups.push(() => server.close());
    return `http://127.0.0.1:${String(port)}`;
  });
}

async function openPage(cdp, origin) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.navigate', { url: origin }, sessionId);

  const evaluate = async (expression) => {
    const result = await cdp.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (result.exceptionDetails !== undefined) {
      throw new Error(`e2e: ${result.exceptionDetails.text ?? 'ошибка в браузере'}`);
    }
    return result.result?.value;
  };

  const waitFor = async (expression, message, timeoutMs = 20_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`e2e: не дождались «${message}»`);
  };

  return { evaluate, waitFor };
}

async function main() {
  if (!existsSync(join(PACKAGE_ROOT, 'dist', 'build-pages.js'))) {
    throw new Error('e2e: нет dist — выполните pnpm --filter @angarika/render build');
  }
  const browserPath = BROWSERS.find((candidate) => existsSync(candidate));
  if (browserPath === undefined) throw new Error('e2e: не найден Edge или Chrome');

  const workDir = mkdtempSync(join(PACKAGE_ROOT, '.tmp-rsc-e2e-'));
  cleanups.push(() => rmSync(workDir, { recursive: true, force: true }));
  writeProject(workDir);
  const { pages, pagesDir, publicDir } = await buildSite(workDir);
  const origin = await startServer(workDir, pages, pagesDir, publicDir);
  await waitForHttp(origin);

  const userDataDir = join(workDir, 'browser');
  mkdirSync(userDataDir, { recursive: true });
  const browser = spawn(
    browserPath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  cleanups.push(() => browser.kill());

  const portFile = join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + 45_000;
  while (!existsSync(portFile) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!existsSync(portFile)) throw new Error('e2e: браузер не открыл DevTools-порт');
  const [debugPort, pathPart] = readFileSync(portFile, 'utf8').trim().split('\n');
  const cdp = await Cdp.connect(`ws://127.0.0.1:${String(debugPort)}${pathPart ?? ''}`);
  cleanups.push(() => cdp.close());

  const page = await openPage(cdp, origin);
  await page.waitFor(
    "document.readyState === 'complete' && typeof globalThis.__webpack_chunk_load__ === 'function'",
    'загрузки router-шим',
  );

  const result = await page.evaluate(`
    (async () => {
      window.__angarikaE2eMarker = 1;
      document.querySelector('a[href="/other"]').click();
      for (let i = 0; i < 100; i += 1) {
        if (location.pathname === '/other' && document.querySelector('button') !== null) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const button = document.querySelector('button');
      const before = button?.textContent ?? '';
      button?.click();
      await new Promise((resolve) => setTimeout(resolve, 100));
      return {
        path: location.pathname,
        marker: window.__angarikaE2eMarker,
        before,
        after: document.querySelector('button')?.textContent ?? '',
        hydrate: document.querySelector('[data-client-hydrate]') !== null,
      };
    })()
  `);

  if (result.marker !== 1) throw new Error('e2e: переход перезагрузил документ');
  if (result.path !== '/other') throw new Error(`e2e: URL ${String(result.path)}`);
  if (result.before !== 'counter:2') throw new Error(`e2e: до клика ${String(result.before)}`);
  if (result.after !== 'counter:3') throw new Error(`e2e: после клика ${String(result.after)}`);
  console.log('e2e: RSC client reference рендерится и интерактивен в браузере');
  process.exit(0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
