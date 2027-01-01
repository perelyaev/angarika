import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HttpError, type RequestLike, type SchemaIssues } from '@angarika/core';
import {
  createElement,
  Suspense,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from 'react';
import * as ReactRuntime from 'react';
import * as ReactDOMServer from 'react-dom/server';
import { isNotFoundError, isRedirectError, PageBuildError } from './errors.js';
import { renderNavigationTree, type NavigationLayoutEntry } from './navigation.js';
import { NAVIGATION_HEADER } from './navigation-header.js';
import { renderRscStream, RSC_HEADER } from './rsc.js';
import { mergeMetadata, normalizeMetadata, resolveMetadata } from './metadata.js';
import { createReactRenderer } from './renderer.js';
import { registerIsr } from './isr.js';
import type {
  CreatePageHandlerOptions,
  LoadedPageModule,
  MarkdownPageModule,
  PageCacheMode,
  PageDataContext,
  PageDebugInfo,
  PageErrorProps,
  PageNotFoundProps,
  PageHandler,
  PageHandlerInput,
  PageLayoutModule,
  PageLayoutProps,
  PageMetadata,
  PageModule,
  PageRenderer,
  PageRoute,
  PageValidation,
} from './types.js';

const DEFAULT_DATA_TIMEOUT_MS = 10_000;
const DEFAULT_CACHE_MAX_AGE = 60;
const BUILD_HINT = 'запустите сборку страниц: angarika pages:build';
const ROOT_LAYOUT = 'layout.js';

const DUPLICATE_HTML =
  'layout вернул <html> внутри обёртки: документ уже содержит <html>. ' +
  'Корневой app/layout.tsx владеет <!doctype html>/<html>/<head>/<body>, ' +
  'вложенные layout и page рендерят только фрагмент.';

const NESTED_HTML_WITHOUT_ROOT =
  'layout вернул <html> внутри обёртки: корневого app/layout.tsx нет, ' +
  'поэтому handler добавляет default shell, а вложенный layout уже отдал <html>. ' +
  'Уберите <html> из вложенного layout или добавьте корневой app/layout.tsx.';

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
  readonly module: Record<string, unknown>;
}

interface IsrEntry {
  readonly html: string;
  readonly revalidate: number;
  readonly tags: readonly string[];
  readonly storedAt: number;
  refreshing: boolean;
  retryAt: number;
}

interface PageErrorModule {
  readonly default: (props: PageErrorProps) => ReactNode;
}

interface PageNotFoundModule {
  readonly default: (props: PageNotFoundProps) => ReactNode;
}

function isNavigationRequest(request: Request): boolean {
  if (request.method !== 'GET') return false;
  if (request.headers.get(NAVIGATION_HEADER) !== '1') return false;
  // Переход внутри сайта: чужой origin не получает разметку страницы.
  const origin = request.headers.get('origin');
  return origin === null || origin === new URL(request.url).origin;
}

/** `<title>` готового документа: metadata уже собрана при рендере. */
function metadataTitle(html: string): string | undefined {
  const match = /<title>([^<]*)<\/title>/u.exec(html);
  return match?.[1];
}

export interface ClientPlaceholder {
  readonly id: string;
  readonly export?: string;
  readonly props: unknown;
}

/**
 * Клиентские placeholders из готовой разметки: `mountClientModules` монтирует
 * их по payload, не сканируя DOM повторно.
 */
export function collectClientPlaceholders(html: string): readonly ClientPlaceholder[] {
  const placeholders: ClientPlaceholder[] = [];
  const pattern = /<div\b([^>]*\bdata-client-module="[^"]*"[^>]*)>/gu;

  for (const match of html.matchAll(pattern)) {
    const attributes = match[1] ?? '';
    const id = attributeValue(attributes, 'data-client-module');
    if (id === undefined) continue;

    const exportName = attributeValue(attributes, 'data-client-export');
    const rawProps = attributeValue(attributes, 'data-client-props');
    let props: unknown = {};
    if (rawProps !== undefined) {
      try {
        props = JSON.parse(decodeHtmlEntities(rawProps));
      } catch {
        props = {};
      }
    }

    placeholders.push({
      id,
      ...(exportName === undefined ? {} : { export: exportName }),
      props,
    });
  }

  return placeholders;
}

export interface HeadTag {
  readonly tag: 'meta' | 'link';
  readonly attrs: Readonly<Record<string, string>>;
}

/**
 * SEO/социальные теги из `<head>` для клиентской навигации. Скрипты, стили и
 * preload сюда не попадают: их подмена на клиенте не нужна и опасна.
 */
export function collectHeadTags(html: string): readonly HeadTag[] {
  const head = /<head[^>]*>([\s\S]*?)<\/head>/iu.exec(html)?.[1] ?? html;
  const tags: HeadTag[] = [];
  const pattern = /<(meta|link)\b([^>]*?)\/?>/giu;

  for (const match of head.matchAll(pattern)) {
    const tag = match[1]?.toLowerCase();
    if (tag !== 'meta' && tag !== 'link') continue;
    const attrs = parseAttributes(match[2] ?? '');
    if (tag === 'meta' && attrs.name === undefined && attrs.property === undefined) continue;
    if (tag === 'link' && attrs.rel === undefined) continue;
    if (tag === 'link' && !['canonical', 'alternate', 'prev', 'next'].includes(attrs.rel ?? '')) {
      continue;
    }
    tags.push({ tag, attrs });
  }

  return tags;
}

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/gu;
  for (const match of source.matchAll(pattern)) {
    const name = match[1]?.toLowerCase();
    if (name === undefined) continue;
    attrs[name] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attrs;
}

function attributeValue(attributes: string, name: string): string | undefined {
  const pattern = new RegExp(`${name}="([^"]*)"`, 'u');
  return pattern.exec(attributes)?.[1];
}

function decodeHtmlEntities(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

interface ValidatedContext {
  readonly params: Record<string, string>;
  readonly query: Record<string, string | string[]>;
  readonly request: Request;
  readonly headers: Headers;
}

interface PageLocation {
  /** Абсолютный путь собранного модуля. */
  readonly outputPath: string;
  /** Путь модуля относительно buildDir (`docs/getting-started/page.js`). */
  readonly relativeOutput: string;
}

interface ResolvedLayout {
  /** Путь layout.js относительно buildDir (`docs/layout.js`). */
  readonly relative: string;
  readonly outputPath: string;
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
 *
 * Layout-цепочка ищется по каталогам собранной страницы (root → ближайший к
 * странице) и оборачивает страницу через `createElement`. Markdown-страница
 * приходит готовым HTML и рендерится в layout через `dangerouslySetInnerHTML`.
 */
export function createPageHandler(options: CreatePageHandlerOptions): PageHandler {
  const buildDir = resolve(options.buildDir);
  const root = resolve(options.root);
  const rscClientManifest = readRscClientManifest(buildDir, options.rscClientBasePath ?? '/client');
  const pages = preparePages(options.pages);
  const cacheMaxAge = options.cacheMaxAge ?? DEFAULT_CACHE_MAX_AGE;
  const dataTimeoutMs = options.dataTimeoutMs ?? DEFAULT_DATA_TIMEOUT_MS;
  if (options.render !== undefined && options.renderer !== undefined) {
    throw new TypeError('createPageHandler: передайте render или renderer, но не оба');
  }
  if (options.render !== undefined && typeof options.render !== 'function') {
    throw new TypeError('createPageHandler: render должен быть функцией');
  }
  if (options.renderer !== undefined && typeof options.renderer.render !== 'function') {
    throw new TypeError('createPageHandler: renderer.render должен быть функцией');
  }
  const renderer: PageRenderer =
    options.renderer ??
    (options.render === undefined ? createReactRenderer() : { render: options.render });
  const render = (element: ReactElement): string | Promise<string> => renderer.render(element);
  const moduleCache = new Map<string, CachedModule>();
  const revalidateCache = new Map<string, IsrEntry>();
  const isrGenerations = new Map<string, number>();
  const revalidateMaxEntries = options.revalidateMaxEntries ?? 500;
  const revalidateRetryAfterMs = options.revalidateRetryAfterMs ?? 1_000;
  const revalidateDir =
    options.revalidateDir === undefined ? undefined : resolve(options.revalidateDir);
  const diskOps = new Map<string, Promise<void>>();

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

  if (!Number.isInteger(revalidateMaxEntries) || revalidateMaxEntries < 1) {
    throw new TypeError(
      `createPageHandler: revalidateMaxEntries должен быть целым >= 1, получено ${String(revalidateMaxEntries)}`,
    );
  }

  if (!Number.isInteger(revalidateRetryAfterMs) || revalidateRetryAfterMs < 0) {
    throw new TypeError(
      `createPageHandler: revalidateRetryAfterMs должен быть целым >= 0, получено ${String(revalidateRetryAfterMs)}`,
    );
  }

  if (options.revalidateDir?.trim() === '') {
    throw new TypeError('createPageHandler: revalidateDir не должен быть пустым');
  }

  if (revalidateDir !== undefined) {
    try {
      mkdirSync(revalidateDir, { recursive: true });
      hydrateIsr(revalidateDir, revalidateMaxEntries, revalidateCache);
    } catch {
      // Дисковый кэш best-effort: ошибка чтения не должна ломать handler.
    }
  }

  /**
   * Один рендер страницы: модуль, layout-цепочка, markdown/React, документ.
   * Общий путь для обычной страницы и `notFound`; различаются только статусом
   * ответа и тем, что 404 не кэшируется.
   */
  const renderPage = async (
    route: PageRoute,
    pathname: string,
    request: Request,
    params: Record<string, string>,
    allowCache: boolean,
  ): Promise<{
    readonly html: string;
    readonly cache?: PageCacheMode;
    readonly revalidate?: number;
    readonly tags?: readonly string[];
  }> => {
    const location = pageLocation(route, root, buildDir);
    const module = await loadPageModule(location.outputPath, route.file, moduleCache);
    const layouts = await resolveLayouts(location.relativeOutput, buildDir);
    const markdown = isMarkdownModule(module);
    const title = markdown ? markdownTitle(module) : undefined;
    const revalidate = markdown ? undefined : pageRevalidate(module);

    safeDebug(options.debug, {
      pathname,
      page: route.file,
      markdown,
      ...(title === undefined ? {} : { title }),
      layouts: layouts.map((layout) => layout.relative),
    });

    // Markdown — доверенный HTML из репозитория: sanitizer для
    // пользовательского контента остаётся отдельным тикетом.
    let element: ReactElement;
    let metadata: PageMetadata = {};
    if (markdown) {
      element = createElement('div', { dangerouslySetInnerHTML: { __html: module.html } });
    } else {
      const rendered = await reactPageElement(module, request, params, dataTimeoutMs);
      element = rendered.element;
      metadata = rendered.metadata;
    }

    metadata = mergeMetadata(await resolveLayoutMetadata(layouts, moduleCache), metadata);
    element = await wrapInLayouts(element, layouts, pathname, moduleCache, metadata);

    let html = await render(element);
    const htmlTags = countHtmlTags(html);

    if (layouts[0]?.relative === ROOT_LAYOUT) {
      if (htmlTags > 1) throw new PageBuildError(DUPLICATE_HTML);
      // React не умеет рендерить <!doctype>: корневой layout отдаёт
      // <html>/<head>/<body>, а doctype добавляет handler.
      html = withDoctype(html, htmlTags);
    } else {
      if (htmlTags > 0) throw new PageBuildError(NESTED_HTML_WITHOUT_ROOT);
      html = defaultShell(
        html,
        metadata.title ?? title ?? pageName(pathname),
        metadata.description,
        metadata.robots,
      );
    }

    const cache = allowCache && !markdown ? module.cache : undefined;
    const tags = markdown ? [] : pageTags(module);

    return {
      html,
      ...(cache === undefined ? {} : { cache }),
      ...(revalidate === undefined ? {} : { revalidate }),
      ...(tags.length === 0 ? {} : { tags }),
    };
  };

  /** Streaming SSR: layout-шелл отдаётся сразу, страница — после data(). */
  const renderStreamingPage = async (
    route: PageRoute,
    pathname: string,
    request: Request,
    params: Record<string, string>,
  ): Promise<Response | undefined> => {
    const location = pageLocation(route, root, buildDir);
    const module = await loadPageModule(location.outputPath, route.file, moduleCache);
    if (isMarkdownModule(module)) return undefined;

    const usePromise = (ReactRuntime as unknown as { use?: (promise: Promise<unknown>) => unknown })
      .use;
    const renderToReadableStream = (
      ReactDOMServer as unknown as {
        renderToReadableStream?: (
          element: ReactElement,
          options?: { signal?: AbortSignal; onError?: (error: unknown) => void },
        ) => Promise<ReadableStream<Uint8Array>>;
      }
    ).renderToReadableStream;
    if (typeof usePromise !== 'function' || typeof renderToReadableStream !== 'function') {
      throw new PageBuildError('Streaming SSR требует React 19 и react-dom/server 19');
    }

    const layouts = await resolveLayouts(location.relativeOutput, buildDir);
    const loadingLayout = await resolveLoading(location.relativeOutput, buildDir);
    const context: PageDataContext = {
      params,
      query: {},
      headers: new Headers(request.headers),
      request,
      signal: request.signal,
    };
    let metadata = await resolveMetadata(module, context, dataTimeoutMs);

    const dataPromise: Promise<Record<string, unknown>> = Promise.resolve()
      .then(() =>
        module.data === undefined
          ? {}
          : runData(module.data, context, dataTimeoutMs, request.signal),
      )
      .then((props: unknown) => {
        if (
          props !== undefined &&
          (typeof props !== 'object' || props === null || Array.isArray(props))
        ) {
          throw new TypeError('page data() должна вернуть объект props');
        }
        return (props ?? {}) as Record<string, unknown>;
      });
    // React навешивает обработчик только при первом рендере: до этого
    // отклонение dataPromise не должно ронять процесс.
    dataPromise.catch(() => undefined);

    let loadingModule: ComponentType | undefined;
    if (loadingLayout !== undefined) {
      const loaded = await importModule(
        loadingLayout.outputPath,
        loadingLayout.relative,
        'loading',
        moduleCache,
      );
      if (typeof loaded.default !== 'function') {
        throw new PageBuildError(`loading.js (${loadingLayout.relative}) не экспортирует default`);
      }
      loadingModule = loaded.default as ComponentType;
    }

    const fallback =
      loadingModule === undefined
        ? createElement('div', null, 'Загрузка…')
        : createElement(loadingModule, {});

    const StreamedPage = (): ReactElement => {
      const props = usePromise(dataPromise) as Record<string, unknown>;
      return createElement(module.default as ComponentType<Record<string, unknown>>, props);
    };

    let element: ReactElement = createElement(Suspense, { fallback }, createElement(StreamedPage));
    metadata = mergeMetadata(await resolveLayoutMetadata(layouts, moduleCache), metadata);
    element = await wrapInLayouts(element, layouts, pathname, moduleCache, metadata);
    if (layouts[0]?.relative !== ROOT_LAYOUT) {
      element = htmlShellElement(
        element,
        metadata.title ?? pageName(pathname),
        metadata.description,
        metadata.robots,
      );
    }

    const stream = await renderToReadableStream(element, {
      signal: request.signal,
      onError(error: unknown) {
        safeOnError(options.onError, error, route);
        // Не отдаём текст исключения в HTML: React использует digest для
        // клиентского восстановления, детали остаются только в onError.
        return 'stream-error';
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  };

  const renderErrorPage = async (
    route: PageRoute,
    pathname: string,
    error: unknown,
  ): Promise<Response | undefined> => {
    try {
      const location = pageLocation(route, root, buildDir);
      const boundary = await resolveErrorBoundary(location.relativeOutput, buildDir);
      if (boundary === undefined) return undefined;

      const module = (await importModule(
        boundary.outputPath,
        boundary.relative,
        'страница',
        moduleCache,
      )) as unknown as PageErrorModule;
      if (typeof module.default !== 'function') return undefined;

      const layouts = await resolveLayouts(boundary.relative, buildDir);
      const safeError = new Error(
        error instanceof PageBuildError ? error.message : 'Внутренняя ошибка сервера',
      );
      let element: ReactElement = createElement(module.default, {
        error: safeError,
        reset: () => undefined,
      });
      element = await wrapInLayouts(element, layouts, pathname, moduleCache);

      let html = await render(element);
      const htmlTags = countHtmlTags(html);
      if (layouts[0]?.relative === ROOT_LAYOUT) {
        if (htmlTags > 1) return undefined;
        html = withDoctype(html, htmlTags);
      } else {
        if (htmlTags > 0) return undefined;
        html = defaultShell(html, 'Ошибка');
      }
      return htmlResponse(html, 'no-store', 500);
    } catch (boundaryError) {
      safeOnError(options.onError, boundaryError, route);
      return undefined;
    }
  };

  const renderNotFoundPage = async (pathname: string): Promise<Response | undefined> => {
    try {
      const outputPath = resolve(buildDir, 'not-found.js');
      if (!(await fileExists(outputPath))) return undefined;
      const module = (await importModule(
        outputPath,
        'not-found.js',
        'страница',
        moduleCache,
      )) as unknown as PageNotFoundModule;
      if (typeof module.default !== 'function') return undefined;

      const layouts = await resolveLayouts('not-found.js', buildDir);
      let element: ReactElement = createElement(module.default, { pathname });
      element = await wrapInLayouts(element, layouts, pathname, moduleCache);

      let html = await render(element);
      const htmlTags = countHtmlTags(html);
      if (layouts[0]?.relative === ROOT_LAYOUT) {
        if (htmlTags > 1) return undefined;
        html = withDoctype(html, htmlTags);
      } else {
        if (htmlTags > 0) return undefined;
        html = defaultShell(html, 'Страница не найдена');
      }
      return htmlResponse(html, 'no-store', 404);
    } catch {
      return undefined;
    }
  };

  const storeIsr = (
    key: string,
    html: string,
    revalidate: number,
    tags: readonly string[],
    generation: number,
  ): void => {
    if ((isrGenerations.get(key) ?? 0) !== generation) return;
    if (revalidateCache.size >= revalidateMaxEntries && !revalidateCache.has(key)) {
      const oldest = revalidateCache.keys().next().value;
      if (oldest !== undefined) {
        revalidateCache.delete(oldest);
        if (revalidateDir !== undefined) removeIsrFile(revalidateDir, oldest, diskOps);
      }
    }
    const entry: IsrEntry = {
      html,
      revalidate,
      tags,
      storedAt: Date.now(),
      refreshing: false,
      retryAt: 0,
    };
    revalidateCache.set(key, entry);
    if (revalidateDir !== undefined) persistIsr(revalidateDir, key, entry, diskOps);
  };

  const invalidateKey = (key: string): void => {
    isrGenerations.set(key, (isrGenerations.get(key) ?? 0) + 1);
    revalidateCache.delete(key);
    if (revalidateDir !== undefined) removeIsrFile(revalidateDir, key, diskOps);
  };

  registerIsr({
    invalidatePath(path, type) {
      for (const key of [...revalidateCache.keys()]) {
        const pathname = new URL(key).pathname;
        const matches =
          type === 'layout'
            ? pathname === path || pathname.startsWith(path === '/' ? '/' : `${path}/`)
            : pathname === path;
        if (matches) invalidateKey(key);
      }
    },
    invalidateTag(tag) {
      for (const [key, entry] of [...revalidateCache.entries()]) {
        if (entry.tags.includes(tag)) invalidateKey(key);
      }
    },
  });

  const inFlight = new Map<string, ReturnType<typeof renderPage>>();
  const renderSingleFlight = (
    route: PageRoute,
    pathname: string,
    request: Request,
    params: Record<string, string>,
  ): ReturnType<typeof renderPage> => {
    const key = singleFlightKey(request);
    const existing = inFlight.get(key);
    if (existing !== undefined) return existing;
    const pending = renderPage(route, pathname, request, params, true).finally(() => {
      inFlight.delete(key);
    });
    inFlight.set(key, pending);
    return pending;
  };

  /**
   * Клиентская навигация (ADR 0012, срез 2): `GET` с `x-angarika-navigation`
   * возвращает JSON `{ pathname, html, title, description, cache }` для
   * частичного обновления документа.
   *
   * Ответ `no-store`: HTML-ISR кэшируется по полному URL и не умеет отдавать
   * фрагмент; фрагмент пересобирается на каждый переход.
   */
  async function renderNavigation(
    route: PageRoute,
    pathname: string,
    request: Request,
    params: Record<string, string>,
  ): Promise<Response | undefined> {
    const location = pageLocation(route, root, buildDir);
    const module = await loadPageModule(location.outputPath, route.file, moduleCache);
    const markdown = isMarkdownModule(module);

    const rendered = await renderPage(route, pathname, request, params, false);
    const layouts = await resolveLayouts(location.relativeOutput, buildDir);
    const modules: NavigationLayoutEntry[] = [];

    for (const layout of layouts) {
      modules.push({ module: await loadLayoutModule(layout, moduleCache) });
    }

    const context = await buildContext(
      request,
      params,
      'validate' in module ? module.validate : undefined,
    );
    const pageElement = markdown
      ? createElement('div', { dangerouslySetInnerHTML: { __html: module.html } })
      : createElement(
          module.default as ComponentType<Record<string, unknown>>,
          await loadProps(module, context, dataTimeoutMs, request.signal),
        );

    const html = await renderNavigationTree(pageElement, modules, {
      pathname,
      context: { ...context, signal: request.signal },
    });

    return new Response(
      JSON.stringify({
        ok: true,
        data: {
          pathname,
          html,
          title:
            metadataTitle(rendered.html) ??
            (markdown ? markdownTitle(module) : undefined) ??
            pathname,
          document: /^\s*<html[\s>]/iu.test(rendered.html),
          client: { modules: collectClientPlaceholders(html) },
          head: collectHeadTags(rendered.html),
          ...(rendered.revalidate === undefined ? {} : { revalidate: rendered.revalidate }),
        },
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          vary: 'x-angarika-navigation',
        },
      },
    );
  }

  /**
   * Server action: POST с полем `$action` вызывает функцию из модуля страницы
   * до рендера. Успех без Response — 303 на тот же путь (PRG), чтобы форма
   * работала без клиентского JS.
   */
  async function runAction(
    route: PageRoute,
    pathname: string,
    request: Request,
    params: Record<string, string>,
  ): Promise<Response | undefined> {
    if (request.method !== 'POST') return undefined;

    const origin = request.headers.get('origin');
    if (origin !== null && origin !== new URL(request.url).origin) {
      throw new HttpError(403, 'Server action вызывается только со своего origin');
    }
    if (request.headers.get('sec-fetch-site') === 'cross-site') {
      throw new HttpError(403, 'Server action вызывается только со своего origin');
    }

    const contentType = request.headers.get('content-type') ?? '';
    if (
      !contentType.includes('application/x-www-form-urlencoded') &&
      !contentType.includes('multipart/form-data')
    ) {
      throw new HttpError(415, 'Server action принимает form-urlencoded или multipart/form-data');
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      throw new HttpError(400, 'Некорректная форма');
    }

    const name = formData.get('$action');
    if (typeof name !== 'string' || name === '') {
      throw new HttpError(400, 'Не указано поле $action');
    }

    const location = pageLocation(route, root, buildDir);
    const module = await loadPageModule(location.outputPath, route.file, moduleCache);
    if (isMarkdownModule(module)) {
      throw new HttpError(405, 'Markdown-страница не поддерживает server actions');
    }

    const action = module.actions?.[name];
    if (typeof action !== 'function') {
      throw new HttpError(404, `Server action "${name}" не найдена`);
    }

    const context = await buildContext(request, params, module.validate);
    const result = await action({ ...context, formData, signal: request.signal });
    if (result instanceof Response) return result;

    const url = new URL(request.url);
    return new Response(null, {
      status: 303,
      headers: {
        location: `${pathname}${url.search}`,
        'cache-control': 'no-store',
      },
    });
  }

  return async function pageHandler(input: PageHandlerInput): Promise<Response> {
    let page: PageRoute | undefined;
    let errorPathname = '';
    let errorRequest: Request | undefined;

    try {
      const normalized = normalizeInput(input);
      errorPathname = normalized.pathname;
      errorRequest = normalized.request;
      const match = matchPage(pages, normalized.pathname);

      // 404 — только когда страницы нет в IR. Если страница есть, но сборки
      // нет, это 500 с подсказкой: иначе пользователь правит URL вместо сборки.
      if (match === null) {
        const notFound = options.notFound;

        if (notFound === undefined) {
          const rendered = await renderNotFoundPage(normalized.pathname);
          return rendered ?? textResponse(404, 'Страница не найдена');
        }

        page = notFound;
        // notFound рендерится напрямую, без повторного поиска по `pages`:
        // его собственный route не делает 404 рекурсивным.
        const rendered = await renderPage(
          notFound,
          normalized.pathname,
          normalized.request,
          {},
          false,
        );

        return htmlResponse(rendered.html, 'no-store', 404);
      }

      page = match.page;
      if (options.rsc === true && normalized.request.headers.get(RSC_HEADER) === '1') {
        const location = pageLocation(match.page, root, buildDir);
        const layouts = await resolveLayouts(location.relativeOutput, buildDir);
        const stream = await renderRscStream({
          pageModulePath: preferRscModule(buildDir, location.outputPath),
          layoutModulePaths: layouts
            .filter(
              (layout) => !(options.rscSkipRootLayout === true && layout.relative === ROOT_LAYOUT),
            )
            .map((layout) => preferRscModule(buildDir, layout.outputPath)),
          pathname: normalized.pathname,
          params: match.params,
          query: queryRecord(new URL(normalized.request.url).searchParams),
          url: normalized.request.url,
          headers: Object.fromEntries(normalized.request.headers),
          timeoutMs: dataTimeoutMs === Infinity ? 30_000 : dataTimeoutMs,
          clientManifest: rscClientManifest,
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'content-type': 'text/x-component; charset=utf-8',
            'cache-control': 'no-store',
            vary: RSC_HEADER,
          },
        });
      }
      if (isNavigationRequest(normalized.request)) {
        const navigation = await renderNavigation(
          match.page,
          normalized.pathname,
          normalized.request,
          match.params,
        );
        if (navigation !== undefined) return navigation;
      }
      if (normalized.request.method === 'POST') {
        const actionResponse = await runAction(
          match.page,
          normalized.pathname,
          normalized.request,
          match.params,
        );
        if (actionResponse !== undefined) return actionResponse;
      }
      const cacheKey = normalized.request.url;
      const generationAtStart = isrGenerations.get(cacheKey) ?? 0;
      if (options.streaming === true) {
        const streamed = await renderStreamingPage(
          match.page,
          normalized.pathname,
          normalized.request,
          match.params,
        );
        if (streamed !== undefined) return streamed;
      }
      const bypassIsr =
        normalized.request.headers.has('cookie') || normalized.request.headers.has('authorization');
      const isr = bypassIsr ? undefined : revalidateCache.get(cacheKey);

      if (isr !== undefined) {
        const age = Date.now() - isr.storedAt;
        if (age >= isr.revalidate * 1000 && !isr.refreshing && Date.now() >= isr.retryAt) {
          isr.refreshing = true;
          void renderSingleFlight(match.page, normalized.pathname, normalized.request, match.params)
            .then((updated) => {
              if (updated.revalidate === undefined || updated.revalidate <= 0) {
                revalidateCache.delete(cacheKey);
                if (revalidateDir !== undefined) {
                  removeIsrFile(revalidateDir, cacheKey, diskOps);
                }
                return;
              }
              storeIsr(
                cacheKey,
                updated.html,
                updated.revalidate,
                updated.tags ?? [],
                generationAtStart,
              );
            })
            .catch((error: unknown) => {
              isr.retryAt = Date.now() + revalidateRetryAfterMs;
              safeOnError(options.onError, error, match.page);
            })
            .finally(() => {
              isr.refreshing = false;
            });
        }
        return htmlResponse(isr.html, isrCacheControl(isr.revalidate), 200, true);
      }

      const rendered = bypassIsr
        ? await renderPage(match.page, normalized.pathname, normalized.request, match.params, true)
        : await renderSingleFlight(
            match.page,
            normalized.pathname,
            normalized.request,
            match.params,
          );

      if (!bypassIsr && rendered.revalidate !== undefined && rendered.revalidate > 0) {
        storeIsr(
          cacheKey,
          rendered.html,
          rendered.revalidate,
          rendered.tags ?? [],
          generationAtStart,
        );
        return htmlResponse(rendered.html, isrCacheControl(rendered.revalidate), 200, true);
      }

      return htmlResponse(
        rendered.html,
        cacheControl(rendered.cache, normalized.request, cacheMaxAge),
        200,
        rendered.cache === 'force-cache',
      );
    } catch (error) {
      if (isRedirectError(error)) {
        return new Response(null, {
          status: error.status,
          headers: { location: error.location, 'cache-control': 'no-store' },
        });
      }

      if (isNotFoundError(error)) {
        if (options.notFound !== undefined && errorRequest !== undefined) {
          try {
            const rendered = await renderPage(
              options.notFound,
              errorPathname,
              errorRequest,
              {},
              false,
            );
            return htmlResponse(rendered.html, 'no-store', 404);
          } catch (fallbackError) {
            safeOnError(options.onError, fallbackError, options.notFound);
          }
        }
        const rendered = await renderNotFoundPage(errorPathname);
        return rendered ?? textResponse(404, 'Страница не найдена');
      }

      if (error instanceof PageValidationError) {
        return validationResponse(error.issues);
      }

      if (error instanceof HttpError) {
        // HttpError из data/стандартной схемы: статус и текст автора, без стека.
        // 5xx — ошибка сервера, её нужно увидеть в onError, иначе инцидент
        // остаётся без диагностики.
        if (error.status >= 500 && page !== undefined) {
          safeOnError(options.onError, error, page);
        }
        return textResponse(error.status, error.message);
      }

      if (page !== undefined) safeOnError(options.onError, error, page);

      if (page !== undefined) {
        const fallback = await renderErrorPage(page, errorPathname, error);
        if (fallback !== undefined) return fallback;
      }

      if (error instanceof PageBuildError) {
        return textResponse(500, error.message);
      }

      return textResponse(500, 'Внутренняя ошибка сервера');
    }
  };
}

async function reactPageElement(
  module: LoadedPageModule,
  request: Request,
  params: Record<string, string>,
  dataTimeoutMs: number,
): Promise<{ readonly element: ReactElement; readonly metadata: PageMetadata }> {
  const pageModule = module as PageModule;
  const context = await buildContext(request, params, pageModule.validate);
  const props = await loadProps(pageModule, context, dataTimeoutMs, request.signal);
  const metadata = await resolveMetadata(
    pageModule,
    { ...context, signal: request.signal },
    dataTimeoutMs,
  );

  return {
    element: createElement(pageModule.default as ComponentType<Record<string, unknown>>, props),
    metadata,
  };
}

/**
 * Оборачивает страницу от ближайшего layout к корневому: последний вызов
 * `createElement` даёт самый внешний элемент, то есть root layout.
 */
async function wrapInLayouts(
  page: ReactElement,
  layouts: readonly ResolvedLayout[],
  pathname: string,
  cache: Map<string, CachedModule>,
  metadata?: PageMetadata,
): Promise<ReactElement> {
  let element = page;

  for (let index = layouts.length - 1; index >= 0; index -= 1) {
    const layout = layouts[index];
    if (layout === undefined) continue;

    const module = await loadLayoutModule(layout, cache);
    const props: PageLayoutProps = {
      children: element,
      pathname,
      ...(metadata === undefined ? {} : { metadata }),
    };
    element = createElement(module.default as ComponentType<PageLayoutProps>, props);
  }

  return element;
}

/** Корневой layout — `layout.js` в buildDir; остальные ищем по префиксам. */
async function resolveLayouts(
  relativeOutput: string,
  buildDir: string,
): Promise<readonly ResolvedLayout[]> {
  const directory = dirname(relativeOutput).replaceAll(sep, '/');
  const segments = directory === '.' || directory === '' ? [] : directory.split('/');
  const layouts: ResolvedLayout[] = [];

  for (let depth = 0; depth <= segments.length; depth += 1) {
    const relative = [...segments.slice(0, depth), ROOT_LAYOUT].join('/');
    const outputPath = resolve(buildDir, relative);
    if (await fileExists(outputPath)) layouts.push({ relative, outputPath });
  }

  return layouts;
}

/** Ближайший `error.js` от каталога страницы к корню. */
async function resolveErrorBoundary(
  relativeOutput: string,
  buildDir: string,
): Promise<ResolvedLayout | undefined> {
  const directory = dirname(relativeOutput).replaceAll(sep, '/');
  const segments = directory === '.' || directory === '' ? [] : directory.split('/');

  for (let depth = segments.length; depth >= 0; depth -= 1) {
    const relative = [...segments.slice(0, depth), 'error.js'].join('/');
    const outputPath = resolve(buildDir, relative);
    if (await fileExists(outputPath)) return { relative, outputPath };
  }
  return undefined;
}

async function resolveLoading(
  relativeOutput: string,
  buildDir: string,
): Promise<ResolvedLayout | undefined> {
  const directory = dirname(relativeOutput).replaceAll(sep, '/');
  const segments = directory === '.' || directory === '' ? [] : directory.split('/');

  for (let depth = segments.length; depth >= 0; depth -= 1) {
    const relative = [...segments.slice(0, depth), 'loading.js'].join('/');
    const outputPath = resolve(buildDir, relative);
    if (await fileExists(outputPath)) return { relative, outputPath };
  }
  return undefined;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function isMarkdownModule(module: LoadedPageModule): module is MarkdownPageModule {
  return typeof (module as MarkdownPageModule).html === 'string';
}

function markdownTitle(module: MarkdownPageModule): string | undefined {
  return typeof module.title === 'string' && module.title.trim() !== '' ? module.title : undefined;
}

function countHtmlTags(html: string): number {
  return (html.match(/<html(?=[\s>])/giu) ?? []).length;
}

/** Документ корневого layout: doctype добавляется, если автор его не задал. */
function withDoctype(html: string, htmlTags: number): string {
  if (htmlTags === 0) return html;
  if (/^\s*<!doctype\s+html/iu.test(html)) return html;

  return `<!doctype html>\n${html}`;
}

/** Минимальная оболочка, если корневого layout нет: doctype + escaped title. */
function htmlShellElement(
  body: ReactNode,
  title: string,
  description?: string,
  robots?: string,
): ReactElement {
  return createElement(
    'html',
    null,
    createElement(
      'head',
      null,
      createElement('meta', { charSet: 'utf-8' }),
      createElement('title', null, title),
      description === undefined
        ? null
        : createElement('meta', { name: 'description', content: description }),
      robots === undefined ? null : createElement('meta', { name: 'robots', content: robots }),
    ),
    createElement('body', null, body),
  );
}

function defaultShell(body: string, title: string, description?: string, robots?: string): string {
  return (
    '<!doctype html>\n<html><head><meta charset="utf-8">' +
    `<title>${escapeHtml(title)}</title>` +
    (description === undefined
      ? ''
      : `<meta name="description" content="${escapeHtml(description)}">`) +
    (robots === undefined ? '' : `<meta name="robots" content="${escapeHtml(robots)}">`) +
    `</head><body>${body}</body></html>`
  );
}

function pageName(pathname: string): string {
  const segments = pathname.split('/').filter((segment) => segment !== '');
  const last = segments[segments.length - 1];

  if (last === undefined) return 'Главная';

  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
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

/**
 * Куда handler'у смотреть за собранным модулем.
 *
 * `page.file` из route-scan — исходник (`app/docs/page.md`); он переводится в
 * зеркальный `.js` внутри buildDir. Уже собранный `.js` можно передать
 * относительно buildDir (тесты, ручная сборка).
 */
/**
 * RSC-worker получает сборку без SSR-копий клиентских модулей: там
 * `'use client'` заменён placeholder-only proxy.
 */
function preferRscModule(buildDir: string, outputPath: string): string {
  const relativeOutput = relative(buildDir, outputPath);
  if (relativeOutput.startsWith('..') || isAbsolute(relativeOutput)) return outputPath;
  const candidate = join(buildDir, '__rsc', relativeOutput);
  return existsSync(candidate) ? candidate : outputPath;
}

interface RscClientManifestEntry {
  readonly id: string;
  readonly chunks: readonly string[];
  readonly name: string;
}

/**
 * Манифест для `renderToReadableStream`: id клиентского модуля →
 * `{ id: URL, chunks: [URL], name: '*' }`. Один бандл — один chunk.
 */
function readRscClientManifest(
  buildDir: string,
  basePath: string,
): Record<string, RscClientManifestEntry> {
  const manifestPath = join(buildDir, 'manifest.json');
  if (!existsSync(manifestPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      client?: { modules?: readonly { id?: unknown; output?: unknown }[] };
    };
    const entries: Record<string, RscClientManifestEntry> = {};
    for (const module of parsed.client?.modules ?? []) {
      if (typeof module.id !== 'string' || typeof module.output !== 'string') continue;
      const url = `${basePath}/${module.output}`;
      entries[module.id] = { id: url, chunks: [url], name: '*' };
    }
    return entries;
  } catch {
    return {};
  }
}

function pageLocation(page: PageRoute, root: string, buildDir: string): PageLocation {
  const file = page.file.replaceAll('\\', '/');

  if (!isAbsolute(file) && /\.(?:mjs|js)$/u.test(file)) {
    const relativeOutput = file.replace(/^\.\//u, '');
    return { outputPath: resolve(buildDir, relativeOutput), relativeOutput };
  }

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

  const relativeOutput = sourceRelative
    .replaceAll('\\', '/')
    .replace(/\.(?:tsx|ts|jsx|md)$/u, '.js');

  return { outputPath: resolve(buildDir, relativeOutput), relativeOutput };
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
  file: string,
  cache: Map<string, CachedModule>,
): Promise<LoadedPageModule> {
  const imported = await importModule(outputPath, file, 'страница', cache);

  if (typeof imported.default === 'function') return imported as unknown as PageModule;
  if (typeof imported.html === 'string') return imported as unknown as MarkdownPageModule;

  throw new PageBuildError(
    `Собранная страница (${file}) не экспортирует ни default-компонент, ни html. ${BUILD_HINT}`,
  );
}

async function loadLayoutModule(
  layout: ResolvedLayout,
  cache: Map<string, CachedModule>,
): Promise<PageLayoutModule> {
  const imported = await importModule(layout.outputPath, layout.relative, 'layout', cache);

  if (typeof imported.default !== 'function') {
    throw new PageBuildError(
      `Собранный layout (${layout.relative}) не экспортирует default-компонент. ${BUILD_HINT}`,
    );
  }

  return imported as unknown as PageLayoutModule;
}

async function resolveLayoutMetadata(
  layouts: readonly ResolvedLayout[],
  cache: Map<string, CachedModule>,
): Promise<PageMetadata> {
  let metadata: PageMetadata = {};
  for (const layout of layouts) {
    const module = await loadLayoutModule(layout, cache);
    metadata = mergeMetadata(metadata, normalizeMetadata(module.metadata));
  }
  return metadata;
}

async function importModule(
  outputPath: string,
  label: string,
  what: 'страница' | 'layout' | 'loading',
  cache: Map<string, CachedModule>,
): Promise<Record<string, unknown>> {
  const noun = what === 'страница' ? 'страница' : what;
  let stats;

  try {
    stats = await stat(outputPath);
  } catch (error) {
    if (isNotFound(error)) {
      throw new PageBuildError(`Собранная ${noun} не найдена (${label}). ${BUILD_HINT}`, {
        cause: error,
      });
    }

    throw new PageBuildError(`Не удалось прочитать собранную ${noun} (${label}). ${BUILD_HINT}`, {
      cause: error,
    });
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
    throw new PageBuildError(`Не удалось загрузить собранную ${noun} (${label}). ${BUILD_HINT}`, {
      cause: error,
    });
  }

  cache.set(outputPath, { mtimeMs: stats.mtimeMs, size: stats.size, module: imported });

  return imported;
}

function pageRevalidate(module: PageModule): number | undefined {
  const value = module.revalidate;
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 0) {
    throw new PageBuildError(`page revalidate должен быть целым >= 0, получено ${String(value)}`);
  }
  return value > 0 ? value : undefined;
}

function pageTags(module: PageModule): readonly string[] {
  const tags: unknown = module.tags;
  if (tags === undefined) return [];
  if (!Array.isArray(tags)) {
    throw new PageBuildError('page tags должен быть массивом непустых строк');
  }
  const result: string[] = [];
  for (const tag of tags as unknown[]) {
    if (typeof tag !== 'string' || tag.trim() === '') {
      throw new PageBuildError('page tags должен быть массивом непустых строк');
    }
    result.push(tag);
  }
  return result;
}

interface IsrDiskEntry {
  readonly key: string;
  readonly html: string;
  readonly revalidate: number;
  readonly storedAt: number;
  readonly tags?: readonly string[];
}

function isrFile(dir: string, key: string): string {
  return join(dir, `${createHash('sha256').update(key).digest('hex')}.json`);
}

function hydrateIsr(dir: string, maxEntries: number, cache: Map<string, IsrEntry>): void {
  const entries: { key: string; entry: IsrEntry }[] = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(dir, file), 'utf8')) as IsrDiskEntry;
      if (
        typeof parsed.key !== 'string' ||
        typeof parsed.html !== 'string' ||
        !Number.isInteger(parsed.revalidate) ||
        parsed.revalidate <= 0 ||
        !Number.isFinite(parsed.storedAt) ||
        parsed.storedAt <= 0 ||
        parsed.storedAt > Date.now() + 300_000
      ) {
        continue;
      }
      if (file !== basename(isrFile(dir, parsed.key))) {
        // Файл не соответствует хэшу ключа: не доверяем и удаляем.
        try {
          unlinkSync(join(dir, file));
        } catch {
          // best-effort
        }
        continue;
      }
      entries.push({
        key: parsed.key,
        entry: {
          html: parsed.html,
          revalidate: parsed.revalidate,
          tags: Array.isArray(parsed.tags)
            ? parsed.tags.filter((tag): tag is string => typeof tag === 'string')
            : [],
          storedAt: parsed.storedAt,
          refreshing: false,
          retryAt: 0,
        },
      });
    } catch {
      // Битый файл кэша не должен мешать старту.
    }
  }

  entries.sort((left, right) => left.entry.storedAt - right.entry.storedAt);
  const kept = entries.slice(-maxEntries);
  for (const item of kept) cache.set(item.key, item.entry);

  const keepFiles = new Set(kept.map((item) => basename(isrFile(dir, item.key))));
  for (const file of readdirSync(dir)) {
    if (keepFiles.has(file)) continue;
    if (!file.endsWith('.json') && !file.startsWith('.tmp-')) continue;
    try {
      unlinkSync(join(dir, file));
    } catch {
      // best-effort
    }
  }
}

function persistIsr(
  dir: string,
  key: string,
  entry: IsrEntry,
  queue: Map<string, Promise<void>>,
): void {
  const file = isrFile(dir, key);
  const temporary = join(dir, `.tmp-${randomUUID()}`);
  const body = JSON.stringify({
    key,
    html: entry.html,
    revalidate: entry.revalidate,
    storedAt: entry.storedAt,
    tags: entry.tags,
  } satisfies IsrDiskEntry);
  enqueueDisk(queue, key, () =>
    mkdir(dir, { recursive: true })
      .then(() => writeFile(temporary, body, 'utf8'))
      .then(() => rename(temporary, file)),
  );
}

function removeIsrFile(dir: string, key: string, queue: Map<string, Promise<void>>): void {
  enqueueDisk(queue, key, () => unlink(isrFile(dir, key)).then(() => undefined));
}

function enqueueDisk(
  queue: Map<string, Promise<void>>,
  key: string,
  operation: () => Promise<void>,
): void {
  const previous = queue.get(key) ?? Promise.resolve();
  const next = previous.then(operation).catch(() => undefined);
  queue.set(key, next);
  void next.then(() => {
    if (queue.get(key) === next) queue.delete(key);
  });
}

function isrCacheControl(revalidate: number): string {
  return `public, s-maxage=${String(revalidate)}, stale-while-revalidate=${String(revalidate)}`;
}

function singleFlightKey(request: Request): string {
  const headers = [...request.headers]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => `${name}:${value}`);
  return [request.url, ...headers].join('\n');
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

function htmlResponse(
  html: string,
  cacheControlValue: string,
  status = 200,
  vary = false,
): Response {
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': cacheControlValue,
      ...(vary ? { vary: 'Cookie, Authorization' } : {}),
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

function safeDebug(debug: ((info: PageDebugInfo) => void) | undefined, info: PageDebugInfo): void {
  if (debug === undefined) return;

  try {
    debug(info);
  } catch {
    // Debug-лог не должен ломать рендер страницы.
  }
}
