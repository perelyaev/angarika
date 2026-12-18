/**
 * Рецепт `angarika add pwa`: маршруты manifest/sw/offline/icons, их
 * контрактный smoke-скрипт и безопасное подключение в `src/app.ts`.
 *
 * Генерация runtime-маршрутов не требует сборки: `@angarika/pwa` остаётся
 * зависимостью проекта, а не CLI. Иконки/offline-страница лежат в `pwa/`.
 */
import { readCliManifest } from './manifest.js';
import { PWA_ICON_192_BASE64, PWA_ICON_512_BASE64 } from './pwa-icons.js';

export const PWA_DEPENDENCY_RANGE = `^${readCliManifest().version}`;
export const PWA_TSX_RANGE = '^4.23.15';
export const PWA_CHECK_SCRIPT = 'tsx scripts/pwa-check.ts';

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

export const PWA_MODULE_TEMPLATE = `/**
 * PWA-маршруты Angarika. Сгенерировано командой angarika add pwa.
 *
 * registerPwa(app) подключает manifest.webmanifest, sw.js, /pwa-register.js,
 * /offline и иконки. version берётся из package.json: меняйте его при
 * изменении precached-контента. HTML-страницы должны подключить
 * <link rel="manifest" href="/manifest.webmanifest"> и
 * <script src="/pwa-register.js" defer></script>.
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
`;

export const PWA_CHECK_TEMPLATE = `/**
 * Smoke-проверка PWA-контракта. Сгенерировано командой angarika add pwa.
 * Запуск: npm run pwa:check (или pnpm pwa:check) после установки зависимостей.
 */
import { readFileSync } from 'node:fs';
import { createPwaApp, registerPwa } from '../src/pwa.js';

const app = createPwaApp({ version: 'pwa-check' });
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
check(
  'app wiring: src/app.ts импортирует и вызывает registerPwa',
  /\\bregisterPwa\\s*\\(/u.test(appSource) && /\\bfrom\\s+['"]\\.\\/pwa\\.js['"]/u.test(appSource),
);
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
check(
  'sw.js: version, offline и precache иконок',
  sw.includes('const VERSION = "pwa-check";') &&
    sw.includes('const OFFLINE = "/offline";') &&
    sw.includes('"/icons/icon-192.png"') &&
    sw.includes('"/icons/icon-512.png"') &&
    sw.includes('"/pwa-register.js"'),
);
check(
  'sw.js: /api и /auth остаются network-only',
  sw.includes('"/api"') && sw.includes('"/auth"'),
);
check(
  'sw.js: безопасный дефолт — HTML не кэшируется как force-cache',
  !sw.includes('"prefix":"/","mode":"force-cache"') &&
    !sw.includes('"prefix":"/docs","mode":"force-cache"'),
);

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

export interface PwaAppPatch {
  readonly content: string;
  readonly changed: boolean;
  readonly mounted: boolean;
  readonly reason: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function scanQuoted(source: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < source.length) {
    const char = source[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === quote) return index + 1;
    if (char === '\n' || char === '\r') return index;
    index += 1;
  }
  return source.length;
}

function scanTemplate(source: string, start: number): number {
  let index = start + 1;
  while (index < source.length) {
    const char = source[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === '`') return index + 1;
    if (char === '$' && source[index + 1] === '{') {
      index = scanTemplateExpression(source, index + 2);
      continue;
    }
    index += 1;
  }
  return source.length;
}

function scanTemplateExpression(source: string, start: number): number {
  let index = start;
  let depth = 1;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "'" || char === '"') {
      index = scanQuoted(source, index, char);
      continue;
    }
    if (char === '`') {
      index = scanTemplate(source, index);
      continue;
    }
    if (char === '/' && next === '/') {
      const newline = source.indexOf('\n', index + 2);
      index = newline === -1 ? source.length : newline;
      continue;
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2);
      index = end === -1 ? source.length : end + 2;
      continue;
    }
    if (char === '{') {
      depth += 1;
      index += 1;
      continue;
    }
    if (char === '}') {
      depth -= 1;
      index += 1;
      if (depth === 0) return index;
      continue;
    }
    index += 1;
  }
  return source.length;
}

function scanRegex(source: string, start: number): number {
  let index = start + 1;
  let inClass = false;
  while (index < source.length) {
    const char = source[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === '\n' || char === '\r') return start;
    if (char === '[') inClass = true;
    else if (char === ']') inClass = false;
    else if (char === '/' && !inClass) {
      index += 1;
      while (index < source.length && /[A-Za-z]/u.test(source[index] ?? '')) index += 1;
      return index;
    }
    index += 1;
  }
  return start;
}

const REGEX_PREFIX_CHARS = new Set([
  '',
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '!',
  '?',
  '&',
  '|',
  '+',
  '-',
  '*',
  '%',
  '^',
  '~',
  '<',
  '>',
]);
const REGEX_PREFIX_WORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
]);

/** Заменяет комментарии, строки, шаблоны и regex на пробелы, сохраняя позиции. */
export function maskNonCode(source: string): string {
  const chars = source.split('');
  const mask = (start: number, end: number): void => {
    for (let index = start; index < end; index += 1) {
      if (chars[index] !== '\n' && chars[index] !== '\r') chars[index] = ' ';
    }
  };
  let index = 0;
  let lastChar = '';
  let lastWord = '';
  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1];
    if (char === '/' && next === '/') {
      const newline = source.indexOf('\n', index + 2);
      const end = newline === -1 ? source.length : newline;
      mask(index, end);
      index = end;
      continue;
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2);
      const stop = end === -1 ? source.length : end + 2;
      mask(index, stop);
      index = stop;
      continue;
    }
    if (char === "'" || char === '"') {
      const end = scanQuoted(source, index, char);
      mask(index, end);
      index = end;
      lastChar = 'x';
      lastWord = '';
      continue;
    }
    if (char === '`') {
      const end = scanTemplate(source, index);
      mask(index, end);
      index = end;
      lastChar = 'x';
      lastWord = '';
      continue;
    }
    if (char === '/' && (REGEX_PREFIX_CHARS.has(lastChar) || REGEX_PREFIX_WORDS.has(lastWord))) {
      const end = scanRegex(source, index);
      if (end > index + 1) {
        mask(index, end);
        index = end;
        lastChar = 'x';
        lastWord = '';
        continue;
      }
    }
    if (/[A-Za-z_$]/u.test(char)) {
      let end = index + 1;
      while (end < source.length && /[\w$]/u.test(source[end] ?? '')) end += 1;
      lastWord = source.slice(index, end);
      lastChar = lastWord.at(-1) ?? '';
      index = end;
      continue;
    }
    if (!/\s/u.test(char)) {
      lastChar = char;
      lastWord = '';
    }
    index += 1;
  }
  return chars.join('');
}

function hasRegisterPwaBinding(source: string, masked: string): boolean {
  const importPattern = /\bimport\b/gu;
  let match: RegExpExecArray | null;
  while ((match = importPattern.exec(masked)) !== null) {
    const rest = masked.slice(match.index + 6).trimStart();
    if (rest.startsWith('(') || rest.startsWith('.')) continue;
    const declaration = /^import\s+([\s\S]*?)\s+from\s+['"][^'"]*['"]/u.exec(
      source.slice(match.index),
    );
    if (declaration?.[1] === undefined) continue;
    const clause = declaration[1].trim();
    if (/^type\s/u.test(clause)) continue;
    const cleaned = clause.replace(/[{}]/gu, ',');
    for (const rawSpecifier of cleaned.split(',')) {
      const specifier = rawSpecifier.trim();
      if (specifier === '' || /^type\s/u.test(specifier)) continue;
      const parts = specifier.split(/\s+as\s+/u);
      const local = (parts[1] ?? parts[0] ?? '').trim();
      if (local === 'registerPwa') return true;
    }
  }
  return false;
}

function hasRegisterPwaCall(masked: string): boolean {
  const pattern = /\bregisterPwa\s*\(/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(masked)) !== null) {
    const before = masked.slice(Math.max(0, match.index - 20), match.index);
    if (/\bfunction\s*$/u.test(before)) continue;
    return true;
  }
  return false;
}

/**
 * Добавляет import и registerPwa(app) перед serve(app) или export default app.
 * Если приложение уже вызывает registerPwa — ничего не меняет.
 */
export function patchPwaApp(source: string): PwaAppPatch {
  const masked = maskNonCode(source);
  if (hasRegisterPwaCall(masked)) {
    return { content: source, changed: false, mounted: true, reason: 'registerPwa уже подключён' };
  }

  const appMatch =
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*createApp\s*\(/u.exec(masked);
  if (appMatch?.[1] === undefined) {
    return {
      content: source,
      changed: false,
      mounted: false,
      reason: 'не найден const app = createApp(...)',
    };
  }
  const appVariable = appMatch[1];
  const servePattern = new RegExp('\\bserve\\s*\\(\\s*' + escapeRegExp(appVariable) + '\\b', 'u');
  const exportPattern = new RegExp(
    '\\bexport\\s+default\\s+' + escapeRegExp(appVariable) + '\\b',
    'u',
  );
  const match = servePattern.exec(masked) ?? exportPattern.exec(masked);
  if (match?.index === undefined) {
    return {
      content: source,
      changed: false,
      mounted: false,
      reason: 'не найдено место подключения (serve(app) или export default app)',
    };
  }
  const lineStart = source.lastIndexOf('\n', match.index) + 1;

  const importLine = "import { registerPwa } from './pwa.js';\n";
  const hasImport = hasRegisterPwaBinding(source, masked);
  let content = source;
  let insertionIndex = lineStart;
  if (!hasImport) {
    if (content.startsWith('#!')) {
      const newline = content.indexOf('\n');
      content =
        newline === -1
          ? content + '\n' + importLine
          : content.slice(0, newline + 1) + importLine + content.slice(newline + 1);
    } else {
      content = importLine + content;
    }
    insertionIndex += importLine.length;
  }
  content =
    content.slice(0, insertionIndex) +
    'registerPwa(' +
    appVariable +
    ');\n\n' +
    content.slice(insertionIndex);

  return {
    content,
    changed: true,
    mounted: true,
    reason: 'registerPwa(' + appVariable + ') вставлен перед serve/export',
  };
}
