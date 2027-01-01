import type { ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createFromFetch } from 'react-server-dom-webpack/client.browser';
import {
  mountClientModules,
  type ClientModulesHandle,
  type ClientModulesOptions,
} from './client-modules.js';
import { RSC_HEADER } from './rsc-header.js';

/**
 * Клиентский router для RSC-payload (ADR 0012).
 *
 * Рендерит Flight-дерево в контейнер внутри уже отрисованного layout:
 * корневой layout остаётся серверным (`createPageHandler({ rscSkipRootLayout: true })`).
 * Это экспериментальный слой: клиентские ссылки (`'use client'`) и гидратация
 * клиентских модулей ещё не входят.
 */
export interface RscNavigationOptions {
  /** Контейнер, в который рендерится страница: элемент или селектор. */
  readonly container: Element | string;
  readonly header?: string;
  readonly linkSelector?: string;
  /** Prefetch по hover/focus; по умолчанию да. */
  readonly prefetch?: boolean;
  /** Кешировать готовые Flight-деревья; по умолчанию да. */
  readonly cache?: boolean;
  /** Максимум записей кеша; по умолчанию 50. */
  readonly cacheLimit?: number;
  /** URL клиентских бандлов: id → URL (как у `mountClientModules`). */
  readonly clientModules?: ClientModulesOptions['modules'];
  /** Загрузчик клиентских бандлов для тестов/кастомных сборок. */
  readonly clientLoader?: ClientModulesOptions['loader'];
  readonly onStart?: (url: string) => void;
  readonly onNavigate?: (pathname: string) => void;
  readonly onError?: (error: unknown, url: string) => void;
}

export interface RscNavigationHandle {
  /** Программная навигация тем же router'ом. */
  readonly navigate: (url: string, options?: { readonly replace?: boolean }) => Promise<void>;
  readonly destroy: () => void;
}

interface RscNavigationState {
  readonly angarikaRsc: true;
}

const DEFAULT_CACHE_LIMIT = 50;

export function mountRscNavigation(options: RscNavigationOptions): RscNavigationHandle {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('mountRscNavigation: нужен браузер');
  }

  const container =
    typeof options.container === 'string'
      ? document.querySelector(options.container)
      : options.container;
  if (container === null) throw new Error('mountRscNavigation: контейнер не найден');
  const mountContainer: Element = container;

  const header = options.header ?? RSC_HEADER;
  const linkSelector = options.linkSelector ?? 'a[href]';
  const prefetchEnabled = options.prefetch !== false;
  const cacheEnabled = options.cache !== false;
  const cacheLimit = options.cacheLimit ?? DEFAULT_CACHE_LIMIT;
  const root: Root = createRoot(container);
  const cache = new Map<string, ReactNode>();
  const inFlight = new Map<string, Promise<ReactNode>>();
  let controller: AbortController | null = null;
  let disposed = false;
  let clientHandle: ClientModulesHandle | null = null;
  let clientTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * RSC-дерево содержит placeholder'ы клиентских модулей (proxy из
   * `buildDir/__rsc`). Монтируем их после коммита React в тот же контейнер.
   */
  function scheduleClientModules(): void {
    const clientModules = options.clientModules;
    if (clientModules === undefined) return;
    if (clientTimer !== null) clearTimeout(clientTimer);
    clientTimer = setTimeout(() => {
      clientTimer = null;
      if (disposed) return;
      clientHandle?.destroy();
      clientHandle = mountClientModules({
        modules: clientModules,
        root: mountContainer,
        remountOnNavigate: false,
        ...(options.clientLoader === undefined ? {} : { loader: options.clientLoader }),
      });
      void clientHandle.mount();
    }, 0);
  }

  function eligibleUrl(target: EventTarget | null): string | null {
    if (!(target instanceof Element)) return null;
    const anchor = target.closest<HTMLAnchorElement>(linkSelector);
    if (anchor === null) return null;
    if (anchor.target !== '' && anchor.target !== '_self') return null;
    if (anchor.hasAttribute('download')) return null;
    if (anchor.dataset.angarikaNav === 'false') return null;

    const href = anchor.getAttribute('href');
    if (href === null || href === '' || href.startsWith('#')) return null;
    const url = new URL(href, window.location.href);
    if (url.origin !== window.location.origin) return null;
    if (url.pathname === window.location.pathname && url.search === window.location.search) {
      return null;
    }
    return url.href;
  }

  /** Загрузить Flight-дерево; кеш и in-flight дедуп не зависят от навигации. */
  function load(url: string, signal?: AbortSignal): Promise<ReactNode> {
    const cached = cache.get(url);
    if (cached !== undefined) return Promise.resolve(cached);

    const pending = inFlight.get(url);
    if (pending !== undefined) return pending;

    const task = (async () => {
      const response = await window.fetch(url, {
        headers: { [header]: '1' },
        credentials: 'same-origin',
        ...(signal === undefined ? {} : { signal }),
      });
      if (
        !response.ok ||
        !(response.headers.get('content-type') ?? '').includes('text/x-component')
      ) {
        throw new Error(`RSC-навигация: неожиданный ответ ${String(response.status)}`);
      }
      const element = await createFromFetch(Promise.resolve(response));
      if (cacheEnabled) {
        cache.set(url, element);
        if (cache.size > cacheLimit) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
      }
      return element;
    })().finally(() => {
      inFlight.delete(url);
    });

    inFlight.set(url, task);
    return task;
  }

  async function navigate(url: string, push: boolean): Promise<void> {
    controller?.abort();
    const current = new AbortController();
    controller = current;

    document.documentElement.setAttribute('data-angarika-navigating', '');
    options.onStart?.(url);
    window.dispatchEvent(new CustomEvent('angarika:navigate-start', { detail: { url } }));

    try {
      const element = await load(url, current.signal);
      if (disposed || current.signal.aborted) return;
      clientHandle?.destroy();
      clientHandle = null;
      root.render(element);
      scheduleClientModules();
      if (push) {
        window.history.pushState({ angarikaRsc: true } satisfies RscNavigationState, '', url);
      }
      const pathname = new URL(url).pathname;
      window.scrollTo(0, 0);
      window.dispatchEvent(new CustomEvent('angarika:navigate', { detail: { pathname } }));
      options.onNavigate?.(pathname);
    } catch (error) {
      if (current.signal.aborted || disposed) return;
      options.onError?.(error, url);
      window.location.assign(url);
    } finally {
      if (controller === current) controller = null;
      if (!disposed) document.documentElement.removeAttribute('data-angarika-navigating');
    }
  }

  function onPrefetch(event: Event): void {
    if (!prefetchEnabled || disposed) return;
    const url = eligibleUrl(event.target);
    if (url !== null) void load(url).catch(() => undefined);
  }

  function onClick(event: MouseEvent): void {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const url = eligibleUrl(event.target);
    if (url === null) return;
    event.preventDefault();
    void navigate(url, true);
  }

  function onPopState(): void {
    if (!disposed) void navigate(window.location.href, false);
  }

  document.addEventListener('click', onClick);
  document.addEventListener('pointerover', onPrefetch);
  document.addEventListener('focusin', onPrefetch);
  window.addEventListener('popstate', onPopState);

  if (!(window.history.state as RscNavigationState | null)?.angarikaRsc) {
    window.history.replaceState(
      { angarikaRsc: true } satisfies RscNavigationState,
      '',
      window.location.href,
    );
  }

  return {
    navigate: async (url, navigateOptions = {}) => {
      const target = new URL(url, window.location.href);
      if (target.origin !== window.location.origin) {
        window.location.assign(target.href);
        return;
      }
      await navigate(target.href, navigateOptions.replace !== true);
    },
    destroy: () => {
      disposed = true;
      if (clientTimer !== null) clearTimeout(clientTimer);
      clientTimer = null;
      clientHandle?.destroy();
      clientHandle = null;
      controller?.abort();
      controller = null;
      document.removeEventListener('click', onClick);
      document.removeEventListener('pointerover', onPrefetch);
      document.removeEventListener('focusin', onPrefetch);
      window.removeEventListener('popstate', onPopState);
      root.unmount();
      document.documentElement.removeAttribute('data-angarika-navigating');
    },
  };
}

export { RSC_HEADER };
