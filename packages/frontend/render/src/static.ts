import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { createElement, type ComponentType, type ReactElement } from 'react';
import { isNotFoundError, isRedirectError, PageBuildError } from './errors.js';
import { mergeMetadata, normalizeMetadata, resolveMetadata } from './metadata.js';
import { createReactRenderer } from './renderer.js';
import type {
  LoadedPageModule,
  MarkdownPageModule,
  PageDataContext,
  PageLayoutModule,
  PageLayoutProps,
  PageMetadata,
  PageModule,
  PageRenderer,
  PageSourceRoute,
  RenderStaticPagesOptions,
  StaticPageResult,
} from './types.js';

const DEFAULT_DATA_TIMEOUT_MS = 10_000;
const DEFAULT_ORIGIN = 'http://localhost';
const ROOT_LAYOUT = 'layout.js';
const BUILD_HINT = 'запустите сборку страниц: angarika pages:build';

/**
 * SSG (R3): рендерит страницы из IR в готовый HTML без HTTP-сервера.
 *
 * Модули берутся из `buildDir` (их собрал `pages:build`), layout-цепочка — по
 * каталогам собранной страницы, `data()` получает синтетический `Request`.
 * Динамические маршруты (`:id`, `*`) раскрываются через `generateStaticParams`;
 * без него они пропускаются (`onSkip`) или падают при `strict`.
 */
export async function renderStaticPages(
  options: RenderStaticPagesOptions,
): Promise<readonly StaticPageResult[]> {
  const root = resolve(options.root);
  const buildDir = resolve(options.buildDir);
  if (options.renderer !== undefined && typeof options.renderer.render !== 'function') {
    throw new TypeError('renderStaticPages: renderer.render должен быть функцией');
  }
  const renderer = options.renderer ?? createReactRenderer();
  const origin = normalizeOrigin(options.origin ?? DEFAULT_ORIGIN);
  const dataTimeoutMs = options.dataTimeoutMs ?? DEFAULT_DATA_TIMEOUT_MS;
  const cache = new Map<string, Record<string, unknown>>();
  const results: StaticPageResult[] = [];
  const seenPaths = new Set<string>();

  for (const page of options.pages) {
    const location = outputLocation(page.file, root, buildDir);
    const module = await loadPageModule(location.outputPath, page.file, cache);

    if (isDynamicPath(page.path)) {
      const generate = (module as PageModule).generateStaticParams;
      if (typeof generate !== 'function') {
        if (options.strict === true) {
          throw new PageBuildError(
            `renderStaticPages: ${page.path}: динамический маршрут требует generateStaticParams`,
          );
        }
        options.onSkip?.({ path: page.path, file: page.file, reason: 'dynamic' });
        continue;
      }

      let paramsList: unknown;
      try {
        paramsList = await runGenerateStaticParams(generate, dataTimeoutMs, page.path);
      } catch (error) {
        if (error instanceof PageBuildError) throw error;
        throw new PageBuildError(
          `renderStaticPages: ${page.path}: generateStaticParams упала: ${errorMessage(error)}`,
          { cause: error },
        );
      }

      const validated = validateStaticParams(paramsList, page.path);
      if (validated.length === 0) {
        if (options.strict === true) {
          throw new PageBuildError(
            `renderStaticPages: ${page.path}: generateStaticParams вернула пустой список`,
          );
        }
        options.onSkip?.({ path: page.path, file: page.file, reason: 'empty' });
        continue;
      }

      const layouts = await resolveLayouts(location.relativeOutput, buildDir);
      for (const params of validated) {
        const pathname = expandDynamicPath(page.path, params);
        assertUniquePath(seenPaths, pathname);
        results.push(
          await renderStaticPage({
            page,
            pathname,
            params,
            module,
            location,
            layouts,
            renderer,
            dataTimeoutMs,
            origin,
            cache,
            debug: options.debug,
          }),
        );
      }
      continue;
    }

    const layouts = await resolveLayouts(location.relativeOutput, buildDir);
    assertUniquePath(seenPaths, page.path);
    results.push(
      await renderStaticPage({
        page,
        pathname: page.path,
        params: {},
        module,
        location,
        layouts,
        renderer,
        dataTimeoutMs,
        origin,
        cache,
        debug: options.debug,
      }),
    );
  }

  return results;
}

interface RenderStaticPageOptions {
  readonly page: PageSourceRoute;
  readonly pathname: string;
  readonly params: Record<string, string>;
  readonly module: LoadedPageModule;
  readonly location: OutputLocation;
  readonly layouts: readonly ResolvedLayout[];
  readonly renderer: PageRenderer;
  readonly dataTimeoutMs: number;
  readonly origin: string;
  readonly cache: Map<string, Record<string, unknown>>;
  readonly debug: RenderStaticPagesOptions['debug'];
}

async function renderStaticPage(options: RenderStaticPageOptions): Promise<StaticPageResult> {
  const { page, pathname, params, module, layouts, renderer, dataTimeoutMs, cache } = options;
  const markdown = isMarkdownModule(module);
  const title = markdown ? markdownTitle(module) : undefined;

  options.debug?.({
    pathname,
    page: page.file,
    markdown,
    ...(title === undefined ? {} : { title }),
    layouts: layouts.map((layout) => layout.relative),
  });

  const request = new Request(new URL(pathname, options.origin));
  let element: ReactElement;
  let metadata: PageMetadata = {};
  if (markdown) {
    element = createElement('div', { dangerouslySetInnerHTML: { __html: module.html } });
  } else {
    let rendered;
    try {
      rendered = await reactPageElement(module, request, dataTimeoutMs, params);
    } catch (error) {
      if (isNotFoundError(error) || isRedirectError(error)) {
        throw new PageBuildError(
          `renderStaticPages: ${pathname}: notFound()/redirect() не поддерживаются в SSG`,
          { cause: error },
        );
      }
      throw error;
    }
    element = rendered.element;
    metadata = rendered.metadata;
  }

  metadata = mergeMetadata(await resolveLayoutMetadata(layouts, cache), metadata);

  for (const layout of [...layouts].reverse()) {
    const layoutModule = await loadLayoutModule(layout.outputPath, layout.relative, cache);
    const props: PageLayoutProps = {
      children: element,
      pathname,
      metadata,
    };
    element = createElement(layoutModule.default as ComponentType<PageLayoutProps>, props);
  }

  let html = await renderer.render(element);
  const htmlTags = countHtmlTags(html);

  if (layouts[0]?.relative === ROOT_LAYOUT) {
    if (htmlTags > 1) {
      throw new PageBuildError(
        `renderStaticPages: ${pathname}: layout вернул <html> внутри обёртки`,
      );
    }
    html = withDoctype(html, htmlTags);
  } else {
    if (htmlTags > 0) {
      throw new PageBuildError(`renderStaticPages: ${pathname}: <html> без корневого layout`);
    }
    html = defaultShell(
      html,
      metadata.title ?? title ?? pageName(pathname),
      metadata.description,
      metadata.robots,
    );
  }

  return { path: pathname, file: outputFile(pathname), html };
}

async function runGenerateStaticParams(
  generate: () => readonly Record<string, string>[] | Promise<readonly Record<string, string>[]>,
  timeoutMs: number,
  pathname: string,
): Promise<unknown> {
  const pending = Promise.resolve().then(() => generate());
  pending.catch(() => undefined);

  if (timeoutMs === Infinity) return pending;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new PageBuildError(
          `renderStaticPages: ${pathname}: generateStaticParams() не завершилась за ${String(timeoutMs)} мс`,
        ),
      );
    }, timeoutMs);
  });

  return Promise.race([pending, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function validateStaticParams(value: unknown, pathname: string): readonly Record<string, string>[] {
  if (!Array.isArray(value)) {
    throw new PageBuildError(
      `renderStaticPages: ${pathname}: generateStaticParams должна вернуть массив`,
    );
  }

  return value.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new PageBuildError(
        `renderStaticPages: ${pathname}: generateStaticParams[${String(index)}] должен быть объектом`,
      );
    }
    const params: Record<string, string> = {};
    for (const [key, item] of Object.entries(entry as Record<string, unknown>)) {
      if (typeof item !== 'string') {
        throw new PageBuildError(
          `renderStaticPages: ${pathname}: параметр ${key} должен быть строкой`,
        );
      }
      params[key] = item;
    }
    return params;
  });
}

function expandDynamicPath(template: string, params: Record<string, string>): string {
  const parts: string[] = [];
  for (const segment of template.split('/')) {
    if (segment.startsWith(':')) {
      const name = segment.slice(1);
      const value = params[name];
      if (value === undefined || !isSafeSegment(value)) {
        throw new PageBuildError(
          `renderStaticPages: ${template}: параметр ${name} отсутствует или небезопасен`,
        );
      }
      parts.push(encodeSegment(value));
      continue;
    }
    if (segment === '*') {
      const value = params['*'];
      if (value === undefined) {
        throw new PageBuildError(`renderStaticPages: ${template}: для wildcard нужен параметр '*'`);
      }
      if (value !== '') {
        const pieces = value.split('/');
        if (!pieces.every(isSafeSegment)) {
          throw new PageBuildError(
            `renderStaticPages: ${template}: wildcard содержит небезопасный сегмент`,
          );
        }
        parts.push(...pieces.map(encodeSegment));
      }
      continue;
    }
    parts.push(segment);
  }

  return `/${parts.filter((part) => part !== '').join('/')}`;
}

function isSafeSegment(value: string): boolean {
  return (
    value !== '' &&
    value !== '.' &&
    value !== '..' &&
    !/[/\\]/u.test(value) &&
    !hasControlChars(value)
  );
}

function encodeSegment(value: string): string {
  return encodeURIComponent(value).replaceAll('*', '%2A');
}

function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0);
    if (code !== undefined && (code < 0x20 || code === 0x7f)) return true;
  }
  return false;
}

function assertUniquePath(seen: Set<string>, pathname: string): void {
  if (seen.has(pathname)) {
    throw new PageBuildError(`renderStaticPages: дубликат пути ${pathname}`);
  }
  seen.add(pathname);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Пишет результат SSG в `outDir`; возвращает записанные файлы. */
export async function writeStaticPages(
  results: readonly StaticPageResult[],
  outDir: string,
): Promise<readonly string[]> {
  const base = resolve(outDir);
  const written: string[] = [];

  for (const result of results) {
    const target = resolve(base, result.file);
    const inside = relative(base, target);
    if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
      throw new PageBuildError(
        `writeStaticPages: ${result.path} ведёт за пределы outDir (${result.file})`,
      );
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, result.html, 'utf8');
    written.push(target);
  }

  return written;
}

/** URL-путь → файл относительно outDir: `/` → `index.html`. */
function outputFile(path: string): string {
  const segments = path.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.some((segment) => segment === '..')) {
    throw new PageBuildError(`renderStaticPages: недопустимый путь страницы ${path}`);
  }
  return segments.length === 0 ? 'index.html' : `${segments.join('/')}/index.html`;
}

function isDynamicPath(path: string): boolean {
  return path.split('/').some((segment) => segment.startsWith(':') || segment.includes('*'));
}

function normalizeOrigin(origin: string): string {
  try {
    return new URL(origin).origin;
  } catch {
    throw new TypeError(
      `renderStaticPages: origin должен быть абсолютным URL, получено «${origin}»`,
    );
  }
}

interface OutputLocation {
  readonly outputPath: string;
  readonly relativeOutput: string;
}

function outputLocation(file: string, root: string, buildDir: string): OutputLocation {
  const normalized = file.replaceAll('\\', '/');
  const prefixes = [`${rootName(root)}/`, 'src/app/', 'app/'];
  const prefix = prefixes.find((candidate) => normalized.startsWith(candidate));
  const relativeSource = prefix === undefined ? normalized : normalized.slice(prefix.length);
  const relativeOutput = relativeSource.replace(/\.(?:tsx|ts|jsx|md)$/u, '.js');

  return { outputPath: resolve(buildDir, relativeOutput), relativeOutput };
}

function rootName(root: string): string {
  const parts = root.split(/[\\/]/u).filter((part) => part !== '');
  return parts[parts.length - 1] ?? 'app';
}

interface ResolvedLayout {
  readonly relative: string;
  readonly outputPath: string;
}

async function resolveLayouts(
  relativeOutput: string,
  buildDir: string,
): Promise<readonly ResolvedLayout[]> {
  const directory = dirname(relativeOutput).replaceAll('\\', '/');
  const segments = directory === '.' || directory === '' ? [] : directory.split('/');
  const layouts: ResolvedLayout[] = [];

  for (let depth = 0; depth <= segments.length; depth += 1) {
    const relative = [...segments.slice(0, depth), ROOT_LAYOUT].join('/');
    const outputPath = resolve(buildDir, relative);
    if (await fileExists(outputPath)) layouts.push({ relative, outputPath });
  }

  return layouts;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function loadPageModule(
  outputPath: string,
  file: string,
  cache: Map<string, Record<string, unknown>>,
): Promise<LoadedPageModule> {
  const imported = await importModule(outputPath, file, cache);

  if (typeof imported.default === 'function') return imported as unknown as PageModule;
  if (typeof imported.html === 'string') return imported as unknown as MarkdownPageModule;

  throw new PageBuildError(
    `Собранная страница (${file}) не экспортирует ни default-компонент, ни html. ${BUILD_HINT}`,
  );
}

async function loadLayoutModule(
  outputPath: string,
  relative: string,
  cache: Map<string, Record<string, unknown>>,
): Promise<PageLayoutModule> {
  const imported = await importModule(outputPath, relative, cache);

  if (typeof imported.default !== 'function') {
    throw new PageBuildError(
      `Собранный layout (${relative}) не экспортирует default-компонент. ${BUILD_HINT}`,
    );
  }

  return imported as unknown as PageLayoutModule;
}

async function resolveLayoutMetadata(
  layouts: readonly { readonly outputPath: string; readonly relative: string }[],
  cache: Map<string, Record<string, unknown>>,
): Promise<PageMetadata> {
  let metadata: PageMetadata = {};
  for (const layout of layouts) {
    const module = await loadLayoutModule(layout.outputPath, layout.relative, cache);
    metadata = mergeMetadata(metadata, normalizeMetadata(module.metadata));
  }
  return metadata;
}

async function importModule(
  outputPath: string,
  label: string,
  cache: Map<string, Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const cached = cache.get(outputPath);
  if (cached !== undefined) return cached;

  let imported: Record<string, unknown>;
  try {
    imported = (await import(pathToImportUrl(outputPath))) as Record<string, unknown>;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new PageBuildError(
      `Не удалось загрузить собранный модуль (${label}): ${reason}. ${BUILD_HINT}`,
      { cause: error },
    );
  }

  cache.set(outputPath, imported);
  return imported;
}

function pathToImportUrl(path: string): string {
  const normalized = path.replaceAll('\\', '/');
  return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
}

async function reactPageElement(
  module: LoadedPageModule,
  request: Request,
  dataTimeoutMs: number,
  params: Record<string, string>,
): Promise<{ readonly element: ReactElement; readonly metadata: PageMetadata }> {
  const pageModule = module as PageModule;
  const context: PageDataContext = {
    params,
    query: {},
    headers: new Headers(request.headers),
    request,
    signal: dataSignal(dataTimeoutMs),
  };
  const props =
    pageModule.data === undefined ? {} : await runData(pageModule.data, context, dataTimeoutMs);
  const metadata = await resolveMetadata(pageModule, context, dataTimeoutMs);

  if (
    props !== undefined &&
    (typeof props !== 'object' || props === null || Array.isArray(props))
  ) {
    throw new TypeError('page data() должна вернуть объект props');
  }

  return {
    element: createElement(
      pageModule.default as ComponentType<Record<string, unknown>>,
      (props ?? {}) as Record<string, unknown>,
    ),
    metadata,
  };
}

/** `data()` с таймаутом: зависшая загрузка не подвешивает SSG. */
function runData(
  data: (context: PageDataContext) => unknown,
  context: PageDataContext,
  timeoutMs: number,
): Promise<unknown> {
  const pending = Promise.resolve().then(() => data(context));
  // data() может отклониться после таймаута: без обработчика Node сообщит
  // unhandled rejection.
  pending.catch(() => undefined);

  if (timeoutMs === Infinity) return pending;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new PageBuildError(`data() не завершилась за ${String(timeoutMs)} мс`));
    }, timeoutMs);
  });

  return Promise.race([pending, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function dataSignal(timeoutMs: number): AbortSignal {
  return timeoutMs === Infinity ? new AbortController().signal : AbortSignal.timeout(timeoutMs);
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

function withDoctype(html: string, htmlTags: number): string {
  if (htmlTags === 0) return html;
  if (/^\s*<!doctype\s+html/iu.test(html)) return html;

  return `<!doctype html>\n${html}`;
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
