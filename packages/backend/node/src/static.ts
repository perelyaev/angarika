import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { Readable } from 'node:stream';
import { HttpError, type Context, type Handler } from '@angarika/core';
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
  /**
   * Dot-сегменты пути (`.env`, `.git/config`) по умолчанию запрещены:
   * раздача корня проекта не должна отдавать секреты. Список — имена,
   * которые разрешены явно (`.well-known` разрешён по умолчанию).
   */
  allowDotfiles?: readonly string[];
}

const DEFAULT_ALLOWED_DOTFILES: readonly string[] = ['.well-known'];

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
  const allowedDotfiles = new Set(options.allowDotfiles ?? DEFAULT_ALLOWED_DOTFILES);

  return async (context: Context) => {
    const raw = context.params['*'] ?? '';
    const root = await rootRealpath();

    // Чистый резолв: декодирование, нормализация, граница корня.
    const resolved = resolvePath(root, raw);
    if (resolved.status !== 200) {
      if (options.spa === true) {
        const index = await locate(join(root, 'index.html'), root, allowedDotfiles);
        if (index !== null) return fileResponse(context, index, options);
      }
      throw notFound();
    }

    // realpath-слой: симлинки наружу корня и stat — уже с I/O.
    const found = await locate(resolved.path, root, allowedDotfiles);

    if (found === null) {
      if (options.spa === true) {
        const index = await locate(join(root, 'index.html'), root, allowedDotfiles);
        if (index !== null) return fileResponse(context, index, options);
      }
      throw notFound();
    }

    return fileResponse(context, found, options);
  };
}

/**
 * Единственная защита от traversal: realpath + префикс корня.
 *
 * indexHop ограничивает «директория → index.html» одним шагом: без него
 * симлинк `index.html → .` даёт бесконечную рекурсию до OOM.
 */
async function locate(
  candidate: string,
  root: string,
  allowedDotfiles: ReadonlySet<string>,
  indexHop = 0,
): Promise<FoundFile | null> {
  let real: string;

  try {
    real = await realpath(candidate);
  } catch {
    return null;
  }

  // Симлинки наружу корня отсекаются здесь же: realpath уже разрешил их.
  if (real !== root && !real.startsWith(root + sep)) return null;

  // Dot-сегменты: `.env` и `.git/config` в корне статики — утечка секретов,
  // а не «редкий файл». Разрешён только явный список.
  if (hasForbiddenDotSegment(real, root, allowedDotfiles)) return null;

  let info;

  try {
    info = await stat(real);
  } catch {
    return null;
  }

  // Директория → index.html (ровно один шаг), листинга нет.
  if (info.isDirectory()) {
    if (indexHop >= 1) return null;
    return locate(join(real, 'index.html'), root, allowedDotfiles, indexHop + 1);
  }

  if (!info.isFile()) return null;

  return { path: real, size: info.size, mtimeMs: info.mtimeMs };
}

/** Есть ли в относительном пути dot-сегмент вне разрешённого списка. */
function hasForbiddenDotSegment(real: string, root: string, allowed: ReadonlySet<string>): boolean {
  if (real === root) return false;

  const relative = real.slice(root.length + 1);
  if (relative === '') return false;

  for (const segment of relative.split(sep)) {
    if (segment.length > 1 && segment.startsWith('.') && !allowed.has(segment)) return true;
  }

  return false;
}

function fileResponse(context: Context, file: FoundFile, options: ServeStaticOptions): Response {
  const etag = `W/"${file.size.toString(16)}-${Math.floor(file.mtimeMs).toString(16)}"`;
  const cacheControl = options.cacheControl ?? 'no-cache';

  if (isNotModified(context.request.headers.get('if-none-match'), etag)) {
    return new Response(null, {
      status: 304,
      headers: { etag, 'cache-control': cacheControl },
    });
  }

  const range = parseRange(context.request.headers.get('range'), file.size);

  if (range === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: {
        'content-range': `bytes */${String(file.size)}`,
        'accept-ranges': 'bytes',
        'cache-control': cacheControl,
      },
    });
  }

  const headers = new Headers({
    'content-type': MIME_TYPES[extname(file.path).toLowerCase()] ?? 'application/octet-stream',
    'content-length': String(range === null ? file.size : range.end - range.start + 1),
    etag,
    'cache-control': cacheControl,
    'last-modified': new Date(file.mtimeMs).toUTCString(),
    'accept-ranges': 'bytes',
  });

  if (range !== null) {
    headers.set(
      'content-range',
      `bytes ${String(range.start)}-${String(range.end)}/${String(file.size)}`,
    );
  }

  const status = range === null ? 200 : 206;

  // HEAD: те же заголовки, без тела и без открытия потока.
  if (context.request.method === 'HEAD') {
    return new Response(null, { status, headers });
  }

  const stream = Readable.toWeb(
    createReadStream(file.path, range === null ? {} : { start: range.start, end: range.end }),
  ) as ReadableStream<Uint8Array>;

  return new Response(stream, { status, headers });
}

/**
 * If-None-Match: список ETag через запятую, weak-сравнение и `*`.
 * Подстрочное совпадение (`includes`) дало бы ложный 304 на чужом теге.
 */
function isNotModified(header: string | null, etag: string): boolean {
  if (header === null) return false;

  const target = etag.replace(/^W\//u, '');

  return header.split(',').some((part) => {
    const token = part.trim();
    return token === '*' || token.replace(/^W\//u, '') === target;
  });
}

interface ByteRange {
  start: number;
  end: number;
}

/**
 * Один диапазон; несколько отклоняем целиком (200), multipart/byteranges
 * не поддерживаем осознанно. null — Range нет/непонятен, отдаём файл.
 */
function parseRange(value: string | null, size: number): ByteRange | 'unsatisfiable' | null {
  if (value === null) return null;

  const match = /^bytes=(.+)$/iu.exec(value.trim());
  if (match?.[1] === undefined) return null;

  const spec = match[1];
  if (spec.includes(',')) return null;

  const parts = /^(\d*)-(\d*)$/u.exec(spec);
  if (parts === null) return null;

  const startText = parts[1] ?? '';
  const endText = parts[2] ?? '';

  if (startText === '' && endText === '') return null;

  if (startText === '') {
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    if (size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(startText);
  if (!Number.isSafeInteger(start) || start < 0) return null;
  if (start >= size) return 'unsatisfiable';

  if (endText === '') return { start, end: size - 1 };

  const end = Number(endText);
  if (!Number.isSafeInteger(end) || end < start) return null;

  return { start, end: Math.min(end, size - 1) };
}

function notFound(): HttpError {
  return new HttpError(404, 'Not found', { code: 'not_found' });
}

export { resolvePath, type ResolveResult } from './resolve.js';
