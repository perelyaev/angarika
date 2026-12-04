import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { Readable } from 'node:stream';
import { HttpError, type Context, type Handler } from '@angarika/backend-core';
import { resolvePath } from './resolve.js';

export interface ServeStaticOptions {
  root: string;
  /**
   * Дефолт 'no-cache': браузер кеширует, но перепроверяет. Агрессивный
   * immutable включается осознанно для хешированных ассетов.
   */
  cacheControl?: string;
  /** SPA: несуществующий путь → index.html со статусом 200. */
  spa?: boolean;
}

/**
 * 25–30 расширений, которые покрывают реальные сайты. Полный mime-db —
 * сотни записей и чужая зависимость; расширяется опцией, когда понадобится.
 */
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.webmanifest': 'application/manifest+json',
};

interface FoundFile {
  path: string;
  size: number;
  mtimeMs: number;
}

/**
 * Раздача файлов. Регистрируется обычным маршрутом:
 * `app.get('/assets/*', serveStatic({ root: './public' }))` — guards,
 * логирование и requestId работают как у любого хендлера.
 */
export function serveStatic(options: ServeStaticOptions): Handler {
  let rootReal: Promise<string> | undefined;
  const rootRealpath = (): Promise<string> => (rootReal ??= realpath(options.root));

  return async (context: Context) => {
    const raw = context.params['*'] ?? '';
    const root = await rootRealpath();

    // Чистый резолв: декодирование, нормализация, граница корня.
    const resolved = resolvePath(root, raw);
    if (resolved.status !== 200) {
      if (options.spa === true) {
        const index = await locate(join(root, 'index.html'), root);
        if (index !== null) return fileResponse(context, index, options);
      }
      throw notFound();
    }

    // realpath-слой: симлинки наружу корня и stat — уже с I/O.
    const found = await locate(resolved.path, root);

    if (found === null) {
      if (options.spa === true) {
        const index = await locate(join(root, 'index.html'), root);
        if (index !== null) return fileResponse(context, index, options);
      }
      throw notFound();
    }

    return fileResponse(context, found, options);
  };
}

/** Единственная защита от traversal: realpath + префикс корня. */
async function locate(candidate: string, root: string): Promise<FoundFile | null> {
  let real: string;

  try {
    real = await realpath(candidate);
  } catch {
    return null;
  }

  // Симлинки наружу корня отсекаются здесь же: realpath уже разрешил их.
  if (real !== root && !real.startsWith(root + sep)) return null;

  let info;

  try {
    info = await stat(real);
  } catch {
    return null;
  }

  // Директория → index.html, листинга нет.
  if (info.isDirectory()) return locate(join(real, 'index.html'), root);
  if (!info.isFile()) return null;

  return { path: real, size: info.size, mtimeMs: info.mtimeMs };
}

function fileResponse(context: Context, file: FoundFile, options: ServeStaticOptions): Response {
  const etag = `W/"${file.size.toString(16)}-${Math.floor(file.mtimeMs).toString(16)}"`;
  const cacheControl = options.cacheControl ?? 'no-cache';

  const ifNoneMatch = context.request.headers.get('if-none-match');
  if (ifNoneMatch?.includes(etag)) {
    return new Response(null, {
      status: 304,
      headers: { etag, 'cache-control': cacheControl },
    });
  }

  const headers = new Headers({
    'content-type': MIME_TYPES[extname(file.path).toLowerCase()] ?? 'application/octet-stream',
    'content-length': String(file.size),
    etag,
    'cache-control': cacheControl,
    'last-modified': new Date(file.mtimeMs).toUTCString(),
  });

  // HEAD: те же заголовки, без тела и без открытия потока.
  if (context.request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  const stream = Readable.toWeb(createReadStream(file.path)) as ReadableStream<Uint8Array>;

  return new Response(stream, { status: 200, headers });
}

function notFound(): HttpError {
  return new HttpError(404, 'Not found', { code: 'not_found' });
}

export { resolvePath, type ResolveResult } from './resolve.js';
