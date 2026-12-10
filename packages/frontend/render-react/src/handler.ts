import { stat } from 'node:fs/promises';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HttpError, type RequestLike, type SchemaIssues } from '@angarika/core';
import { createElement, type ComponentType } from 'react';
import { renderToString } from 'react-dom/server';
import { PageBuildError } from './errors.js';
import type {
  CreatePageHandlerOptions,
  PageCacheMode,
  PageDataContext,
  PageHandler,
  PageHandlerInput,
  PageModule,
  PageRender,
  PageRoute,
  PageValidation,
} from './types.js';

const DEFAULT_DATA_TIMEOUT_MS = 10_000;
const DEFAULT_CACHE_MAX_AGE = 60;
const BUILD_HINT = 'запустите сборку страниц: angarika pages:build';

interface StaticSegment {
  readonly kind: 'static';
  readonly value: string;
}

interface ParamSegment {
  readonly kind: 'param';
  readonly name: string;
}

interface WildcardSegment {
  readonly kind: 'wildcard';
  readonly name: string;
}

type RouteSegment = StaticSegment | ParamSegment | WildcardSegment;

interface PreparedPage {
  readonly page: PageRoute;
  readonly segments: readonly RouteSegment[];
  readonly score: number;
}

interface PreparedMatch {
  readonly page: PageRoute;
  readonly params: Record<string, string>;
}

interface NormalizedInput {
  readonly request: Request;
  readonly pathname: string;
}

interface CachedModule {
  readonly mtimeMs: number;
  readonly size: number;
  readonly module: PageModule;
}

interface ValidatedContext {
  readonly params: Record<string, string>;
  readonly query: Record<string, string | string[]>;
  readonly request: Request;
  readonly headers: Headers;
}

/** Ожидаемый 400: issues — про вход, не про внутренности сервера. */
class PageValidationError extends Error {
  readonly issues: SchemaIssues;

  constructor(issues: SchemaIssues) {
    super('Ошибка валидации');
    this.name = 'PageValidationError';
    this.issues = issues;
  }
}

class PageDataTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`data() не завершилась за ${String(timeoutMs)} мс`);
    this.name = 'PageDataTimeoutError';
  }
}

/**
 * Создаёт обработчик страниц для `app.get('/*', handler)`.
 *
 * Контракт: страница должна быть в IR (`pages`), а её JS-модуль — в `buildDir`.
 * Renderer не сканирует `app/` и не транспилирует TSX: это делает CLI.
 */
export function createPageHandler(options: CreatePageHandlerOptions): PageHandler {
  const buildDir = resolve(options.buildDir);
  const root = resolve(options.root);
  const pages = preparePages(options.pages);
  const cacheMaxAge = options.cacheMaxAge ?? DEFAULT_CACHE_MAX_AGE;
  const dataTimeoutMs = options.dataTimeoutMs ?? DEFAULT_DATA_TIMEOUT_MS;
  const render: PageRender = options.render ?? ((element) => renderToString(element));
  const moduleCache = new Map<string, CachedModule>();

  if (!Number.isInteger(cacheMaxAge) || cacheMaxAge < 0) {
    throw new TypeError(
      `createPageHandler: cacheMaxAge должен быть >= 0, получено ${String(cacheMaxAge)}`,
    );
  }

  if (dataTimeoutMs !== Infinity && (!Number.isFinite(dataTimeoutMs) || dataTimeoutMs <= 0)) {
    throw new TypeError(
      `createPageHandler: dataTimeoutMs должен быть > 0 или Infinity, получено ${String(dataTimeoutMs)}`,
    );
  }

  return async function pageHandler(input: PageHandlerInput): Promise<Response> {
    let page: PageRoute | undefined;

    try {
      const normalized = normalizeInput(input);
      const match = matchPage(pages, normalized.pathname);

      // 404 — только когда страницы нет в IR. Если страница есть, но сборки
      // нет, это 500 с подсказкой: иначе пользователь правит URL вместо сборки.
      if (match === null) return textResponse(404, 'Страница не найдена');

      page = match.page;
      const outputPath = pageOutputPath(match.page, root, buildDir);
      const module = await loadPageModule(outputPath, match.page, moduleCache);
      const context = await buildContext(normalized.request, match.params, module.validate);
      const props = await loadProps(module, context, dataTimeoutMs, normalized.request.signal);
      const element = createElement(
        module.default as ComponentType<Record<string, unknown>>,
        props,
      );
      const html = await render(element);

      return htmlResponse(html, cacheControl(module.cache, normalized.request, cacheMaxAge));
    } catch (error) {
      if (error instanceof PageValidationError) {
        return validationResponse(error.issues);
      }

      if (error instanceof HttpError) {
        // HttpError из data/стандартной схемы: статус и текст автора, без стека.
        return textResponse(error.status, error.message);
      }

      if (page !== undefined) safeOnError(options.onError, error, page);

      if (error instanceof PageBuildError) {
        return textResponse(500, error.message);
      }

      return textResponse(500, 'Внутренняя ошибка сервера');
    }
  };
}

function preparePages(pages: readonly PageRoute[]): readonly PreparedPage[] {
  const prepared = pages.map((page) => {
    const segments = parseRoute(page.route);
    const score = segments.reduce((sum, segment) => sum + segmentScore(segment), 0);

    return { page, segments, score };
  });

  // Статика приоритетнее :param, :param — wildcard. Сравниваем сегменты
  // слева направо, а не сумму: `/foo/*` должен выигрывать у `/:a/:b`.
  // Одинаковые по весу маршруты сохраняют порядок IR; конфликт ловит route-scan.
  return prepared.sort(comparePages);
}

function comparePages(left: PreparedPage, right: PreparedPage): number {
  const length = Math.max(left.segments.length, right.segments.length);

  for (let index = 0; index < length; index += 1) {
    const leftSegment = left.segments[index];
    const rightSegment = right.segments[index];

    // Маршрут без сегмента (короткий статический) специфичнее wildcard-хвоста.
    if (leftSegment === undefined) return -1;
    if (rightSegment === undefined) return 1;

    const difference = segmentScore(rightSegment) - segmentScore(leftSegment);
    if (difference !== 0) return difference;
  }

  return right.score - left.score;
}

function parseRoute(route: string): readonly RouteSegment[] {
  return route
    .split('/')
    .filter((part) => part !== '')
    .map((part): RouteSegment => {
      if (part.startsWith('*')) {
        const name = part.slice(1);
        return { kind: 'wildcard', name: name === '' ? '*' : name };
      }

      if (part.startsWith(':')) return { kind: 'param', name: part.slice(1) };
      return { kind: 'static', value: part };
    });
}

function segmentScore(segment: RouteSegment): number {
  switch (segment.kind) {
    case 'static':
      return 3;
    case 'param':
      return 2;
    case 'wildcard':
      return 1;
  }
}

function matchPage(pages: readonly PreparedPage[], pathname: string): PreparedMatch | null {
  const parts = pathname.split('/').filter((part) => part !== '');

  for (const page of pages) {
    const params = matchSegments(page.segments, parts);
    if (params !== null) return { page: page.page, params };
  }

  return null;
}

function matchSegments(
  segments: readonly RouteSegment[],
  parts: readonly string[],
): Record<string, string> | null {
  const params: Record<string, string> = {};

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment === undefined) return null;

    if (segment.kind === 'wildcard') {
      params[segment.name] = parts.slice(index).join('/');
      return params;
    }

    const part = parts[index];
    if (part === undefined) return null;

    if (segment.kind === 'static') {
      if (part !== segment.value) return null;
      continue;
    }

    params[segment.name] = part;
  }

  return segments.length === parts.length ? params : null;
}

function isContextInput(input: PageHandlerInput): input is { readonly request: RequestLike } {
  return 'request' in input;
}

function normalizeInput(input: PageHandlerInput): NormalizedInput {
  const like: RequestLike = isContextInput(input) ? input.request : input;
  const request = toRequest(like);
  const pathname = like.pathname ?? new URL(like.url).pathname;

  return { request, pathname };
}

/**
 * Быстрый RequestLike ядра (Node fast-mode) не является Request. Для data()
 * собираем настоящий Request: там нужны signal/headers/url, а тело странице
 * не нужно. headersEntries есть у FastRequest, поэтому заголовки не теряются.
 */
function toRequest(like: RequestLike): Request {
  if (typeof Request !== 'undefined' && like instanceof Request) return like;

  const headers = new Headers();

  if (like.headersEntries !== undefined) {
    for (const [name, value] of like.headersEntries()) headers.append(name, value);
  } else {
    // HeadersLike гарантирует только get/has. Для SSR-контекста достаточно
    // заголовков, по которым data принимает решения; остальные — опциональны.
    for (const name of ['authorization', 'cookie', 'accept', 'user-agent']) {
      const value = like.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
  }

  return new Request(like.url, { method: like.method, headers });
}

function queryRecord(searchParams: URLSearchParams): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};

  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key);
    const first = values[0];
    if (first === undefined) continue;
    query[key] = values.length > 1 ? values : first;
  }

  return query;
}

async function buildContext(
  request: Request,
  params: Record<string, string>,
  validation: PageValidation | undefined,
): Promise<ValidatedContext> {
  const rawQuery = queryRecord(new URL(request.url).searchParams);
  let validatedParams: Record<string, string> = params;
  let validatedQuery: Record<string, string | string[]> = rawQuery;

  if (validation?.params !== undefined) {
    const value = await validateSchema(validation.params, params);
    if (isRecord(value)) validatedParams = value as Record<string, string>;
  }

  if (validation?.query !== undefined) {
    const value = await validateSchema(validation.query, rawQuery);
    if (isRecord(value)) validatedQuery = value as Record<string, string | string[]>;
  }

  return {
    params: validatedParams,
    query: validatedQuery,
    request,
    headers: new Headers(request.headers),
  };
}

async function validateSchema(
  schema: NonNullable<PageValidation['params']>,
  value: unknown,
): Promise<unknown> {
  const result = await schema['~standard'].validate(value);

  if ('issues' in result) throw new PageValidationError(result.issues);
  return result.value;
}

async function loadProps(
  module: PageModule,
  context: ValidatedContext,
  timeoutMs: number,
  requestSignal: AbortSignal,
): Promise<Record<string, unknown>> {
  if (module.data === undefined) return {};

  const result = await runData(module.data, context, timeoutMs, requestSignal);
  if (result === undefined) return {};
  if (!isRecord(result)) {
    const kind = Array.isArray(result) ? 'array' : result === null ? 'null' : typeof result;
    throw new TypeError(`page data() должна вернуть объект props, получено: ${kind}`);
  }

  return result;
}

function runData(
  data: (context: PageDataContext) => unknown,
  context: ValidatedContext,
  timeoutMs: number,
  requestSignal: AbortSignal,
): Promise<unknown> {
  const controller = new AbortController();
  const abort = (reason: unknown): void => {
    if (!controller.signal.aborted) controller.abort(reason);
  };
  const onRequestAbort = (): void => {
    abort(requestSignal.reason);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;

  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener(
      'abort',
      () => {
        reject(abortError(controller.signal));
      },
      { once: true },
    );
  });

  if (requestSignal.aborted) abort(requestSignal.reason);
  else requestSignal.addEventListener('abort', onRequestAbort, { once: true });

  const dataPromise = Promise.resolve().then(() => data({ ...context, signal: controller.signal }));
  // data() может проигнорировать signal и отклониться уже после ответа 500:
  // без этого обработчика Node сообщил бы unhandled rejection.
  dataPromise.catch(() => undefined);

  const racers: Promise<unknown>[] = [dataPromise, aborted];

  if (timeoutMs !== Infinity) {
    racers.push(
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const error = new PageDataTimeoutError(timeoutMs);
          abort(error);
          reject(error);
        }, timeoutMs);
      }),
    );
  }

  return Promise.race(racers).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
    requestSignal.removeEventListener('abort', onRequestAbort);
  });
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error('data() прервана');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pageOutputPath(page: PageRoute, root: string, buildDir: string): string {
  const file = page.file.replaceAll('\\', '/');

  // Уже собранный JS можно передать относительно buildDir (тесты, ручная сборка).
  if (!isAbsolute(file) && /\.(?:mjs|js)$/u.test(file)) return resolve(buildDir, file);

  const absoluteSource = isAbsolute(file) ? file : resolve(process.cwd(), file);
  let sourceRelative = relative(root, absoluteSource);

  // route-scan отдаёт file относительно корня проекта (`app/...`), а root —
  // каталог `app/`. Если относительный путь вышел за root, убираем префикс.
  if (sourceRelative.startsWith('..') || isAbsolute(sourceRelative)) {
    const rootName = basename(root);
    const appMarker = file.indexOf('app/');

    if (file.startsWith(`${rootName}/`)) sourceRelative = file.slice(rootName.length + 1);
    else if (appMarker >= 0 && (appMarker === 0 || file[appMarker - 1] === '/')) {
      sourceRelative = file.slice(appMarker + 'app/'.length);
    } else sourceRelative = file;
  }

  const compiled = sourceRelative.replace(/\.(?:tsx|ts|jsx)$/u, '.js');
  return resolve(buildDir, compiled);
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

async function loadPageModule(
  outputPath: string,
  page: PageRoute,
  cache: Map<string, CachedModule>,
): Promise<PageModule> {
  let stats;

  try {
    stats = await stat(outputPath);
  } catch (error) {
    if (isNotFound(error)) {
      throw new PageBuildError(`Собранная страница не найдена (${page.file}). ${BUILD_HINT}`, {
        cause: error,
      });
    }

    throw new PageBuildError(
      `Не удалось прочитать собранную страницу (${page.file}). ${BUILD_HINT}`,
      { cause: error },
    );
  }

  const cached = cache.get(outputPath);
  if (cached?.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    return cached.module;
  }

  let imported: Record<string, unknown>;

  try {
    // Query с mtime/size не даёт Node закэшировать старый модуль после
    // пересборки; жёсткий кэш импортов был бы сильнее CLI-контракта.
    const url = `${pathToFileURL(outputPath).href}?v=${String(stats.mtimeMs)}-${String(stats.size)}`;
    imported = (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
  } catch (error) {
    throw new PageBuildError(
      `Не удалось загрузить собранную страницу (${page.file}). ${BUILD_HINT}`,
      { cause: error },
    );
  }

  if (typeof imported.default !== 'function') {
    throw new PageBuildError(
      `Собранная страница (${page.file}) не экспортирует default-компонент. ${BUILD_HINT}`,
    );
  }

  const module = imported as unknown as PageModule;
  cache.set(outputPath, { mtimeMs: stats.mtimeMs, size: stats.size, module });

  return module;
}

function cacheControl(mode: PageCacheMode | undefined, request: Request, maxAge: number): string {
  if (mode !== 'force-cache') return 'no-store';

  // Персональные ответы не должны попадать в общий HTTP-кэш даже если
  // автор страницы попросил force-cache.
  if (request.headers.has('cookie') || request.headers.has('authorization')) {
    return 'private, no-store';
  }

  return `public, max-age=${String(maxAge)}`;
}

function htmlResponse(html: string, cacheControlValue: string): Response {
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': cacheControlValue,
    },
  });
}

function textResponse(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function validationResponse(issues: SchemaIssues): Response {
  const body = JSON.stringify({
    ok: false,
    error: 'Ошибка валидации',
    code: 'validation_error',
    issues: issues.map(serializeIssue),
  });

  return new Response(body, {
    status: 400,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function serializeIssue(issue: SchemaIssues[number]): Record<string, unknown> {
  const serialized: Record<string, unknown> = { message: issue.message };

  if (issue.path !== undefined) {
    serialized.path = issue.path.map((segment) => {
      if (typeof segment === 'object' && 'key' in segment) {
        return String(segment.key);
      }

      return String(segment);
    });
  }

  return serialized;
}

function safeOnError(
  onError: ((error: unknown, page: PageRoute) => void) | undefined,
  error: unknown,
  page: PageRoute,
): void {
  if (onError === undefined) return;

  try {
    onError(error, page);
  } catch {
    // Диагностика не должна превращать 500 в исключение из handler.
  }
}
