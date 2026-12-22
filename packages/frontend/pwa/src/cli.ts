/**
 * Рецепт `angarika add pwa`: шаблоны manifest/sw/offline/icons и их
 * контрактный smoke-скрипт. Живёт в пакете-владельце PWA; CLI только
 * оркестрирует запись файлов и патч приложения.
 *
 * Подпуть `@angarika/pwa/cli` — Node-only (version читается из package.json).
 */
import { readFileSync } from 'node:fs';
import { PWA_ICON_192_BASE64, PWA_ICON_512_BASE64 } from './cli-icons.js';

const pwaVersion = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

/** @internal Шаблон рецепта CLI; не публичный контракт. */
export const PWA_DEPENDENCY_RANGE = `^${pwaVersion}`;
/** @internal Шаблон рецепта CLI; не публичный контракт. */
export const PWA_TSX_RANGE = '^4.23.15';
/** @internal Шаблон рецепта CLI; не публичный контракт. */
export const PWA_CHECK_SCRIPT = 'tsx scripts/pwa-check.ts';

/** @deprecated Внутренний шаблон рецепта; используйте pwaFiles(). Удаляется из public exports в 3.0. */
/** @internal Шаблон рецепта CLI; не публичный контракт. */
export const PWA_OFFLINE_HTML = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#0f172a">
  <title>Нет сети</title>
  <style>
    :root { color-scheme: light; font-family: ui-sans-serif, system-ui, "Segoe UI", Roboto, Arial, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f7f8fb; color: #18202f; }
    main { width: min(34rem, calc(100% - 2rem)); padding: 2rem; background: #fff; border: 1px solid #e3e7ef; border-radius: 12px; }
    h1 { margin-top: 0; font-size: 1.6rem; }
    p { line-height: 1.55; color: #5a6577; }
    a { color: #2457d6; font-weight: 600; }
  </style>
</head>
<body>
  <main>
    <h1>Нет сети</h1>
    <p>Страница недоступна без подключения к интернету. Ранее открытые страницы остаются доступны.</p>
    <a href="/">Повторить</a>
  </main>
</body>
</html>
`;

/** @deprecated Внутренний шаблон рецепта; используйте pwaFiles(). Удаляется из public exports в 3.0. */
/** @internal Шаблон рецепта CLI; не публичный контракт. */
export const PWA_MODULE_TEMPLATE = `/**
 * PWA-маршруты Angarika. Сгенерировано командой angarika add pwa.
 *
 * registerPwa(app) подключает manifest.webmanifest, sw.js, /pwa-register.js,
 * /offline и иконки. version берётся из package.json: меняйте его при
 * изменении precached-контента. HTML-страницы должны подключить
 * <link rel="manifest" href="/manifest.webmanifest"> и
 * <script src="/pwa-register.js" defer></script>. Повторный вызов на том же
 * app игнорируется: побеждает первый вызов (first-wins).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp, type App } from '@angarika/core';
import {
  buildManifest,
  buildServiceWorker,
  type CacheRoute,
  type PwaIcon,
} from '@angarika/pwa';

export interface PwaOptions {
  readonly name?: string;
  readonly shortName?: string;
  readonly description?: string;
  readonly startUrl?: string;
  readonly version?: string;
  readonly routes?: readonly CacheRoute[];
  readonly networkOnly?: readonly string[];
  readonly shell?: readonly string[];
  readonly offlineHtml?: string;
}

const DEFAULT_NAME = 'Angarika app';
const DEFAULT_VERSION = '1';
const ICONS: readonly PwaIcon[] = [
  { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
  { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
];
const DEFAULT_ROUTES: readonly CacheRoute[] = [
  { prefix: '/offline', mode: 'force-cache' },
  { prefix: '/icons', mode: 'force-cache' },
  { prefix: '/pwa-register.js', mode: 'force-cache' },
  // Безопасный дефолт: офлайн-фолбэк для корня и /docs, но без кэширования
  // пользовательского HTML. Публичные разделы включите в options.routes
  // с mode: 'force-cache' (только для публичных/неперсонализированных страниц).
  { prefix: '/', mode: 'no-store' },
  { prefix: '/docs', mode: 'no-store' },
];
const DEFAULT_NETWORK_ONLY = ['/healthz', '/sw.js', '/manifest.webmanifest'];
const DEFAULT_SHELL = ['/offline', '/icons/icon-192.png', '/icons/icon-512.png', '/pwa-register.js'];
const REGISTER_SCRIPT = [
  "if ('serviceWorker' in navigator) {",
  "  window.addEventListener('load', function () {",
  "    navigator.serviceWorker.register('/sw.js').catch(function () {});",
  '  });',
  '}',
].join('\\n');

function projectFile(relative: string): string | URL {
  const nearModule = new URL('../' + relative, import.meta.url);
  if (existsSync(nearModule)) return nearModule;
  return resolve(process.cwd(), relative);
}

function packageField(field: 'name' | 'version'): string | undefined {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(projectFile('package.json'), 'utf8'),
    );
    if (typeof raw !== 'object' || raw === null) return undefined;
    const value = (raw as Record<string, unknown>)[field];
    return typeof value === 'string' && value !== '' ? value : undefined;
  } catch {
    return undefined;
  }
}

function readPng(name: string): Uint8Array<ArrayBuffer> {
  const file = readFileSync(projectFile('pwa/icons/' + name));
  const bytes = new Uint8Array(file.byteLength);
  bytes.set(file);
  return bytes;
}

const registeredApps = new WeakSet<App>();

export function registerPwa(app: App, options: PwaOptions = {}): App {
  if (registeredApps.has(app)) return app;
  const name = options.name ?? packageField('name') ?? DEFAULT_NAME;
  const version = options.version ?? packageField('version') ?? DEFAULT_VERSION;
  const manifest = buildManifest({
    name,
    ...(options.shortName === undefined ? {} : { shortName: options.shortName }),
    ...(options.description === undefined ? {} : { description: options.description }),
    ...(options.startUrl === undefined ? {} : { startUrl: options.startUrl }),
    display: 'standalone',
    themeColor: '#0f172a',
    backgroundColor: '#ffffff',
    icons: ICONS,
  });
  const serviceWorker = buildServiceWorker({
    version,
    routes: options.routes ?? DEFAULT_ROUTES,
    shell: options.shell ?? DEFAULT_SHELL,
    offlineUrl: '/offline',
    networkOnly: [...DEFAULT_NETWORK_ONLY, ...(options.networkOnly ?? [])],
  });
  const offlineHtml =
    options.offlineHtml ??
    readFileSync(projectFile('pwa/offline.html'), 'utf8');
  const icon192 = readPng('icon-192.png');
  const icon512 = readPng('icon-512.png');

  app.get('/manifest.webmanifest', () =>
    new Response(manifest, {
      status: 200,
      headers: {
        'content-type': 'application/manifest+json; charset=utf-8',
        'cache-control': 'no-cache',
      },
    }),
  );
  app.get('/sw.js', () =>
    new Response(serviceWorker, {
      status: 200,
      headers: {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-cache',
        'service-worker-allowed': '/',
      },
    }),
  );
  app.get('/pwa-register.js', () =>
    new Response(REGISTER_SCRIPT, {
      status: 200,
      headers: {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'public, max-age=86400',
      },
    }),
  );
  app.get('/offline', () =>
    new Response(offlineHtml, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'public, max-age=0, must-revalidate',
      },
    }),
  );
  for (const [src, body] of [
    ['/icons/icon-192.png', icon192],
    ['/icons/icon-512.png', icon512],
  ] as const) {
    app.get(src, () =>
      new Response(body, {
        status: 200,
        headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' },
      }),
    );
  }
  registeredApps.add(app);
  return app;
}

export function createPwaApp(options: PwaOptions = {}): App {
  return registerPwa(createApp(), options);
}
export default registerPwa;
`;

/** @deprecated Внутренний шаблон рецепта; используйте pwaFiles(). Удаляется из public exports в 3.0. */
/** @internal Шаблон рецепта CLI; не публичный контракт. */
export const PWA_CHECK_TEMPLATE = `/**
 * Smoke-проверка PWA-контракта. Сгенерировано командой angarika add pwa.
 * Запуск: npm run pwa:check (или pnpm pwa:check) после установки зависимостей.
 */
import { readFileSync } from 'node:fs';
import { createPwaApp, registerPwa } from '../src/pwa.js';

let app: ReturnType<typeof createPwaApp> = createPwaApp({ version: 'pwa-check' });
let failures = 0;

function check(name: string, ok: boolean): void {
  console.log((ok ? 'PASS ' : 'FAIL ') + name);
  if (!ok) failures += 1;
}

async function get(path: string): Promise<Response> {
  return app.fetch(new Request('http://localhost' + path));
}

function pngSize(bytes: Uint8Array): { readonly width: number; readonly height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

let appSource = '';
try {
  appSource = readFileSync(new URL('../src/app.ts', import.meta.url), 'utf8');
} catch {
  appSource = '';
}
// app.ts не исполняется: опции registerPwa разбираются статически ниже.
const usingActualApp = false;
function scanAppCode(source: string): { readonly noComments: string; readonly codeOnly: string } {
  let noComments = '';
  let codeOnly = '';
  let index = 0;
  const slash = String.fromCharCode(47);
  const star = String.fromCharCode(42);
  const backslash = String.fromCharCode(92);
  const newline = String.fromCharCode(10);
  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';
    if (char === slash && next === slash) {
      while (index < source.length && source[index] !== newline) {
        noComments += ' ';
        codeOnly += ' ';
        index += 1;
      }
      continue;
    }
    if (char === slash && next === star) {
      noComments += '  ';
      codeOnly += '  ';
      index += 2;
      while (index < source.length && !(source[index] === star && source[index + 1] === slash)) {
        const printed = source[index] === newline ? newline : ' ';
        noComments += printed;
        codeOnly += printed;
        index += 1;
      }
      if (index < source.length) {
        noComments += '  ';
        codeOnly += '  ';
        index += 2;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === String.fromCharCode(96)) {
      const quote = char;
      noComments += char;
      codeOnly += ' ';
      index += 1;
      while (index < source.length) {
        const inner = source[index] ?? '';
        if (inner === backslash) {
          noComments += inner + (source[index + 1] ?? '');
          codeOnly += '  ';
          index += 2;
          continue;
        }
        if (inner === quote) {
          noComments += inner;
          codeOnly += ' ';
          index += 1;
          break;
        }
        noComments += inner;
        codeOnly += inner === newline ? newline : ' ';
        index += 1;
      }
      continue;
    }
    noComments += char;
    codeOnly += char;
    index += 1;
  }
  return { noComments, codeOnly };
}
function hasPwaCall(code: string, names: readonly string[]): boolean {
  let index = 0;
  while (index < code.length) {
    const char = code[index] ?? '';
    if (!/[A-Za-z_$]/u.test(char)) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < code.length && /[A-Za-z0-9_$]/u.test(code[end] ?? '')) end += 1;
    const name = code.slice(index, end);
    if (names.includes(name)) {
      let cursor = end;
      while (cursor < code.length && /\\s/u.test(code[cursor] ?? '')) cursor += 1;
      if (code[cursor] === '(') {
        const before = code.slice(Math.max(0, index - 20), index).trimEnd();
        if (!before.endsWith('function')) return true;
      }
    }
    index = end;
  }
  return false;
}
const scannedApp = scanAppCode(appSource);
const pwaBindings: string[] = [];
const importPattern = /\\bimport\\s+([\\s\\S]*?)\\s+from\\s+['"]([^'"]*)['"]/gu;
let importMatch: RegExpExecArray | null;
while ((importMatch = importPattern.exec(scannedApp.noComments)) !== null) {
  const rawClause = (importMatch[1] ?? '').trim();
  const modulePath = importMatch[2] ?? '';
  if (modulePath !== './pwa.js' || /^type\\s/u.test(rawClause)) continue;
  const open = rawClause.indexOf('{');
  const close = rawClause.lastIndexOf('}');
  if (open === -1 || close <= open) continue;
  for (const rawSpecifier of rawClause.slice(open + 1, close).split(',')) {
    const specifier = rawSpecifier.trim();
    if (specifier === '' || /^type\\s/u.test(specifier)) continue;
    const parts = specifier.split(/\\s+as\\s+/u);
    if ((parts[0] ?? '').trim() === 'registerPwa') {
      const local = (parts[1] ?? parts[0] ?? '').trim();
      if (local !== '') pwaBindings.push(local);
    }
  }
}
const appWired = pwaBindings.some((local) => hasPwaCall(scannedApp.codeOnly, [local]));
check('app wiring: src/app.ts импортирует и вызывает registerPwa', appWired);
if (!appWired) {
  console.log(
    'HINT: если registerPwa импортирован как default или namespace — это ложный FAIL; проверьте подключение вручную.',
  );
}
let staticOptionsParsed = false;
let staticOptionsUnavailable = false;
const staticRoutes: { readonly path: string; readonly cache: string }[] = [];
if (appWired && appSource !== '') {
  try {
    const ts = (await import('typescript')) as typeof import('typescript');
    const sourceFile = ts.createSourceFile(
      'app.ts',
      appSource,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const visit = (node: import('typescript').Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        pwaBindings.includes(node.expression.text)
      ) {
        const options = node.arguments[1];
        if (options !== undefined && ts.isObjectLiteralExpression(options)) {
          for (const property of options.properties) {
            if (!ts.isPropertyAssignment(property)) continue;
            const name = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)
              ? property.name.text
              : '';
            if (name !== 'routes' || !ts.isObjectLiteralExpression(property.initializer)) continue;
            staticOptionsParsed = true;
            for (const routeProperty of property.initializer.properties) {
              if (!ts.isPropertyAssignment(routeProperty)) continue;
              const routeName = ts.isStringLiteral(routeProperty.name)
                ? routeProperty.name.text
                : ts.isIdentifier(routeProperty.name)
                  ? routeProperty.name.text
                  : '';
              if (routeName === '') continue;
              let cache = '';
              if (ts.isObjectLiteralExpression(routeProperty.initializer)) {
                for (const option of routeProperty.initializer.properties) {
                  if (
                    ts.isPropertyAssignment(option) &&
                    ts.isIdentifier(option.name) &&
                    option.name.text === 'cache' &&
                    ts.isStringLiteral(option.initializer)
                  ) {
                    cache = option.initializer.text;
                  }
                }
              }
              staticRoutes.push({ path: routeName, cache });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  } catch {
    // typescript недоступен: статический разбор опций пропускается.
    staticOptionsParsed = false;
    staticOptionsUnavailable = true;
  }
}
if (staticOptionsParsed) {
  const safePrefixes = ['/offline', '/icons', '/pwa-register.js'];
  const unsafeForceCache = staticRoutes.filter(
    (route) =>
      route.cache === 'force-cache' &&
      !safePrefixes.some((prefix) => route.path.startsWith(prefix)),
  );
  check(
    'custom options: force-cache только на безопасных префиксах',
    unsafeForceCache.length === 0,
  );
  if (unsafeForceCache.length > 0) {
    console.log(
      'HINT: force-cache на HTML-маршрутах устаревает и ломает обновления: ' +
        unsafeForceCache.map((route) => route.path).join(', '),
    );
  }
}
let idempotent = false;
try {
  registerPwa(app);
  idempotent = true;
} catch {
  idempotent = false;
}
check('registerPwa идемпотентен на том же app', idempotent);

const manifestResponse = await get('/manifest.webmanifest');
const manifestText = await manifestResponse.text();
let manifest: {
  readonly name?: string;
  readonly start_url?: string;
  readonly display?: string;
  readonly icons?: readonly { readonly src?: string; readonly sizes?: string }[];
} = {};
try {
  manifest = JSON.parse(manifestText) as typeof manifest;
} catch {
  manifest = {};
}
check(
  'manifest: 200, application/manifest+json',
  manifestResponse.status === 200 &&
    manifestResponse.headers.get('content-type') === 'application/manifest+json; charset=utf-8',
);
check('manifest: cache-control no-cache', manifestResponse.headers.get('cache-control') === 'no-cache');
const manifestIcons = Array.isArray(manifest.icons) ? manifest.icons : [];
check(
  'manifest: icons 192/512',
  manifestIcons.some((icon) => icon.sizes === '192x192') &&
    manifestIcons.some((icon) => icon.sizes === '512x512'),
);
check('manifest: standalone', manifest.display === 'standalone');

const swResponse = await get('/sw.js');
const sw = await swResponse.text();
check(
  'sw.js: 200, text/javascript, Service-Worker-Allowed',
  swResponse.status === 200 &&
    swResponse.headers.get('content-type') === 'text/javascript; charset=utf-8' &&
    swResponse.headers.get('service-worker-allowed') === '/',
);
check('sw.js: cache-control no-cache', swResponse.headers.get('cache-control') === 'no-cache');
const versionMatches = sw.includes('const VERSION = "pwa-check";');
check(
  'sw.js: version, offline и precache иконок',
  versionMatches &&
    sw.includes('const OFFLINE = "/offline";') &&
    sw.includes('"/icons/icon-192.png"') &&
    sw.includes('"/icons/icon-512.png"') &&
    sw.includes('"/pwa-register.js"'),
);
if (!usingActualApp) {
  check(
    'sw.js: /api и /auth остаются network-only',
    sw.includes('"/api"') && sw.includes('"/auth"'),
  );
  check(
    'sw.js: безопасный дефолт — HTML не кэшируется как force-cache',
    !sw.includes('"prefix":"/","mode":"force-cache"') &&
      !sw.includes('"prefix":"/docs","mode":"force-cache"'),
  );
}

const registerResponse = await get('/pwa-register.js');
const registerScript = await registerResponse.text();
check(
  'pwa-register.js: JS-клиент регистрирует /sw.js',
  registerResponse.status === 200 &&
    registerResponse.headers.get('content-type') === 'text/javascript; charset=utf-8' &&
    registerScript.includes("navigator.serviceWorker.register('/sw.js')"),
);

for (const icon of [
  { path: '/icons/icon-192.png', size: 192 },
  { path: '/icons/icon-512.png', size: 512 },
]) {
  const response = await get(icon.path);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const dimensions = pngSize(bytes);
  check(
    icon.path + ': PNG ' + icon.size + 'x' + icon.size + ', image/png',
    response.status === 200 &&
      response.headers.get('content-type') === 'image/png' &&
      bytes[0] === 137 &&
      bytes[1] === 80 &&
      bytes[2] === 78 &&
      bytes[3] === 71 &&
      dimensions.width === icon.size &&
      dimensions.height === icon.size,
  );
}

const offlineResponse = await get('/offline');
const offlineHtml = await offlineResponse.text();
check(
  'offline: 200, HTML, public max-age=0',
  offlineResponse.status === 200 &&
    offlineResponse.headers.get('content-type') === 'text/html; charset=utf-8' &&
    offlineResponse.headers.get('cache-control') === 'public, max-age=0, must-revalidate' &&
    offlineHtml.length > 0,
);

if (failures > 0) {
  console.error('pwa-check: ' + String(failures) + ' FAIL');
  process.exitCode = 1;
} else {
  console.log('pwa-check: OK');
}
console.log(
  'NOTE: проверен PWA-модуль; manifest-ссылка и /pwa-register.js в HTML проверяются браузерной приёмкой.',
);
console.log(
  staticOptionsParsed
    ? 'NOTE: опции src/app.ts проверены статически, приложение не исполнялось.'
    : staticOptionsUnavailable
      ? 'NOTE: typescript недоступен — статическая проверка опций пропущена.'
      : 'NOTE: кастомные опции registerPwa не найдены — проверен модуль с дефолтными опциями.',
);
`;

const PWA_TEXT_FILES: Readonly<Record<string, string>> = {
  'src/pwa.ts': PWA_MODULE_TEMPLATE,
  'scripts/pwa-check.ts': PWA_CHECK_TEMPLATE,
  'pwa/offline.html': PWA_OFFLINE_HTML,
};

export function pwaFiles(): Readonly<Record<string, string | Uint8Array>> {
  return {
    ...PWA_TEXT_FILES,
    'pwa/icons/icon-192.png': new Uint8Array(Buffer.from(PWA_ICON_192_BASE64, 'base64')),
    'pwa/icons/icon-512.png': new Uint8Array(Buffer.from(PWA_ICON_512_BASE64, 'base64')),
  };
}
/** Описание точки подключения registerPwa(app) для CLI-патчера приложения. */
/** @internal Шаблон рецепта CLI; не публичный контракт. */
export const PWA_APP_REGISTRATION = {
  importModule: './pwa.js',
  importName: 'registerPwa',
  factoryName: 'createApp',
} as const;

/** Маршруты, которые регистрирует сгенерированный PWA-модуль. */
/** @internal Шаблон рецепта CLI; не публичный контракт. */
export const PWA_ROUTES = [
  '/manifest.webmanifest',
  '/sw.js',
  '/pwa-register.js',
  '/offline',
] as const;
