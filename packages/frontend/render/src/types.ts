import type { RawResponse, RequestLike, StandardSchemaV1 } from '@angarika/core';
import type { ReactElement, ReactNode } from 'react';

/**
 * Запись страницы из IR `route-scan`.
 *
 * `route` — шаблон пути (`/products/:id`), `file` — исходник (`app/.../page.tsx`)
 * либо уже собранный `.js` относительно `buildDir` (удобно в тестах и для
 * ручной сборки). Renderer не исполняет сканер: список страниц передаёт CLI.
 */
export interface PageRoute {
  readonly route: string;
  readonly file: string;
}

/** Кэш страницы: только два значения, серверного кэша в MVP нет. */
export type PageCacheMode = 'no-store' | 'force-cache';

/** Контекст `data()`: только серверные значения, без `window`/`document`. */
export interface PageDataContext {
  /** Параметры маршрута после validate (по умолчанию строки из URL). */
  readonly params: Record<string, string>;
  /** Query после validate: одиночное значение строкой, повтор — массивом. */
  readonly query: Record<string, string | string[]>;
  readonly headers: Headers;
  readonly request: Request;
  /** Абортится по таймауту `dataTimeoutMs` или при отмене запроса. */
  readonly signal: AbortSignal;
}

/** Контекст server action: те же данные, что у `data()`, плюс форма. */
export interface PageActionContext extends PageDataContext {
  readonly formData: FormData;
}

/**
 * Server action страницы. Прогрессивная форма шлёт POST с полем `$action`;
 * handler вызывает функцию до рендера и отвечает 303 на тот же путь.
 * Вернуть `Response` можно, чтобы управлять статусом и телом вручную.
 */
export type PageAction = (context: PageActionContext) => unknown;

/**
 * Запрос клиентской навигации (ADR 0012, срез 2).
 *
 * Используется и страницами, и layouts: в дереве RSC layout тоже загружает
 * данные и должен видеть тот же контекст запроса, что и страница.
 */
export interface NavigationDataContext {
  readonly params: Record<string, string>;
  readonly query: Record<string, string | string[]>;
  readonly headers: Headers;
  readonly request: Request;
  readonly signal: AbortSignal;
}

/**
 * Схемы страницы. Валидируются сырые `params`/`query` до `data`; body у
 * страницы нет. Output схемы попадает в `PageDataContext`.
 */
export interface PageValidation {
  readonly params?: StandardSchemaV1;
  readonly query?: StandardSchemaV1;
}

/** Минимальная форма собранного модуля страницы. */
export interface PageModule {
  /** React-компонент страницы: получает props из `data()`. */
  readonly default: (props: Record<string, unknown>) => ReactNode;
  /** Серверная загрузка props; вызывается до рендера. */
  readonly data?: (context: PageDataContext) => unknown;
  /** Standard Schema для params/query. */
  readonly validate?: PageValidation;
  /** `force-cache` включает публичный Cache-Control, `no-store` — дефолт. */
  readonly cache?: PageCacheMode;
  /**
   * ISR: сколько секунд ответ считается свежим. `0`/отсутствие — без ISR.
   * После истечения handler отдаёт stale-ответ и обновляет его в фоне.
   */
  readonly revalidate?: number;
  /**
   * SSG: конкретные значения параметров для динамического маршрута.
   * Каждый элемент — `{ id: '1' }` для `:id` или `{ '*': 'a/b' }` для `*`.
   */
  readonly generateStaticParams?: () =>
    readonly Record<string, string>[] | Promise<readonly Record<string, string>[]>;
  /** Статические метаданные страницы. */
  readonly metadata?: PageMetadata;
  /** Динамические метаданные; вызываются после контекста params/query. */
  readonly generateMetadata?: (context: PageDataContext) => PageMetadata | Promise<PageMetadata>;
  /** Теги ISR для `revalidateTag`. */
  readonly tags?: readonly string[];
  /** Server actions: имя из поля `$action` → обработчик. */
  readonly actions?: Readonly<Record<string, PageAction>>;
}

export interface PageMetadata {
  readonly title?: string;
  readonly description?: string;
  readonly robots?: string;
}

/**
 * Props layout-компонента.
 *
 * `children` — страница (или вложенный layout), `pathname` — фактический путь
 * запроса: read-only инъекция для активной навигации. `data`/`validate` у
 * layout нет — только разметка и статические props.
 */
export interface PageLayoutProps {
  readonly children?: ReactNode;
  readonly pathname: string;
  readonly metadata?: PageMetadata;
}

/** Props `error.tsx`: минимальный Error без стека и reset-заглушка. */
export interface PageErrorProps {
  readonly error: Error;
  readonly reset: () => void;
}

/** Props корневого `not-found.tsx`. */
export interface PageNotFoundProps {
  readonly pathname: string;
}

/** Минимальная форма собранного layout-модуля. */
export interface PageLayoutModule {
  readonly default: (props: PageLayoutProps) => ReactNode;
  /** Метаданные по умолчанию для страниц под этим layout. */
  readonly metadata?: PageMetadata;
  /**
   * Данные layout для клиентской навигации: в SSR-layout данных нет, при
   * навигации дерево собирается заново вместе с его пропсами.
   */
  readonly data?: (context: NavigationDataContext) => unknown;
}

/**
 * Собранный markdown-модуль: готовая HTML-строка вместо JSX.
 *
 * `title` — plain text первого `#`; если заголовка нет, поле отсутствует.
 */
export interface MarkdownPageModule {
  readonly html: string;
  readonly title?: string;
}

/** Собранная страница: React-компонент (`page.tsx`) или HTML (`page.md`). */
export type LoadedPageModule = PageModule | MarkdownPageModule;

/** Диагностика рендера при включённом `debug`. */
export interface PageDebugInfo {
  readonly pathname: string;
  /** Исходник страницы из IR (`app/docs/page.md`). */
  readonly page: string;
  readonly markdown: boolean;
  readonly title?: string;
  /** Цепочка layout-модулей относительно buildDir: root → ближайший к странице. */
  readonly layouts: readonly string[];
}

/**
 * Порт рендера (R2): принимает React-элемент и отдаёт HTML.
 * Реализация по умолчанию — `createReactRenderer`.
 */
export interface PageRenderer {
  render(element: ReactElement): string | Promise<string>;
}

/**
 * Минимальная форма IR-маршрута из `@angarika/approuter`: renderer не
 * импортирует сканер, ему нужны только путь и исходник.
 */
export interface PageSourceRoute {
  readonly path: string;
  readonly file: string;
}

/** Результат статической генерации одной страницы. */
export interface StaticPageResult {
  /** URL-путь документа (`/docs/getting-started`). */
  readonly path: string;
  /** Файл относительно `outDir` (`docs/getting-started/index.html`). */
  readonly file: string;
  readonly html: string;
}

export interface RenderStaticPagesOptions {
  /** Каталог `app/` или `src/app/`. */
  readonly root: string;
  /** Каталог собранных модулей (`.angarika/pages`). */
  readonly buildDir: string;
  /** Страницы из IR `approuter` (`path` + `file`). */
  readonly pages: readonly PageSourceRoute[];
  /** Порт рендера; по умолчанию `createReactRenderer()`. */
  readonly renderer?: PageRenderer;
  /** `data()` получает этот URL (по умолчанию `http://localhost`). */
  readonly origin?: string;
  /** Таймаут `data()`, мс; по умолчанию 10 000. */
  readonly dataTimeoutMs?: number;
  /** Диагностика layout-цепочки на страницу. */
  readonly debug?: (info: PageDebugInfo) => void;
  /** Сообщать о пропущенных динамических маршрутах (по умолчанию пропуск беззвучен). */
  readonly onSkip?: (info: StaticPageSkipInfo) => void;
  /** Падать на динамическом маршруте вместо пропуска. */
  readonly strict?: boolean;
}

export interface StaticPageSkipInfo {
  readonly path: string;
  readonly file: string;
  readonly reason: 'dynamic' | 'empty';
}

/** Инъекция рендера: в проде — `renderToString`, в тестах — свой. */
export type PageRender = PageRenderer['render'];

/** Контекст, который handler получает от `app.get('/*', handler)`. */
export interface PageHandlerContext {
  readonly request: RequestLike;
  readonly params?: Record<string, string>;
}

/**
 * Handler принимает либо настоящий `Request` (тесты, прямой вызов), либо
 * ctx-подобный объект с полем `request` (как `Context` из ядра).
 */
export type PageHandlerInput = Request | PageHandlerContext;

/**
 * Текущая реализация всегда возвращает `Response`: его понимает и fetch-путь,
 * и `app.handle`. RawResponse оставлен в типе результата как контракт для
 * будущего raw-режима транспорта, но не выдаётся handler'ом.
 */
export type PageHandlerResult = Response | RawResponse;

export type PageHandler = (input: PageHandlerInput) => Promise<Response>;

export interface CreatePageHandlerOptions {
  /** Каталог `app/` относительно cwd проекта. */
  readonly root: string;
  /** Каталог собранных страниц (`.angarika/pages`). */
  readonly buildDir: string;
  /** Страницы из route-scan: route + исходный/собранный файл. */
  readonly pages: readonly PageRoute[];
  /** Функциональный рендер; для нового кода используйте `renderer`. */
  readonly render?: PageRender;
  /** Порт рендера; альтернатива `render`. Передавать только один из двух. */
  readonly renderer?: PageRenderer;
  /** Диагностика: стек и причина не уходят в HTML, только сюда. */
  readonly onError?: (error: unknown, page: PageRoute) => void;
  /**
   * Debug-лог layout-цепочки: порядок и источники (`layout.js` →
   * `docs/layout.js`) плюс markdown/title. Вызывается для каждого рендера,
   * только если опция задана.
   */
  readonly debug?: (info: PageDebugInfo) => void;
  /** Таймаут только `data()`, мс. `Infinity` отключает. */
  readonly dataTimeoutMs?: number;
  /** max-age для `force-cache`, секунды. */
  readonly cacheMaxAge?: number;
  /** Максимум записей ISR-кэша в памяти; по умолчанию 500. */
  readonly revalidateMaxEntries?: number;
  /** Пауза после неудачного фонового обновления ISR, мс; по умолчанию 1000. */
  readonly revalidateRetryAfterMs?: number;
  /** Каталог для дискового ISR; без него кэш только in-memory. */
  readonly revalidateDir?: string;
  /**
   * Страница для 404: рендерится в своей layout-цепочке с status 404, когда
   * маршрута нет в `pages`. Обычно `{ route: '/404', file: 'app/404/page.tsx' }`.
   * Без опции handler отвечает текущим текстовым 404.
   */
  readonly notFound?: PageRoute;
  /**
   * React Streaming SSR + `loading.tsx`: отдаёт shell с fallback и досылает
   * страницу после `data()`. Не сочетается с ISR (всегда `no-store`).
   */
  readonly streaming?: boolean;
  /**
   * Experimental RSC: `GET` с заголовком `x-angarika-rsc: 1` получает Flight
   * payload из отдельного worker'а с условием `react-server`.
   */
  readonly rsc?: boolean;
  /**
   * RSC: не включать корневой layout в payload. Нужно клиентскому router'у,
   * который рендерит страницу в контейнер внутри уже отрисованного layout.
   */
  readonly rscSkipRootLayout?: boolean;
  /** URL-префикс клиентских бандлов для RSC-манифеста; по умолчанию `/client`. */
  readonly rscClientBasePath?: string;
}
