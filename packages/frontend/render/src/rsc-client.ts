import type { ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createFromFetch } from 'react-server-dom-webpack/client.browser';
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
  readonly onNavigate?: (pathname: string) => void;
  readonly onError?: (error: unknown, url: string) => void;
}

export interface RscNavigationHandle {
  readonly destroy: () => void;
}

interface RscNavigationState {
  readonly angarikaRsc: true;
}

export function mountRscNavigation(options: RscNavigationOptions): RscNavigationHandle {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('mountRscNavigation: нужен браузер');
  }

  const container =
    typeof options.container === 'string'
      ? document.querySelector(options.container)
      : options.container;
  if (container === null) throw new Error('mountRscNavigation: контейнер не найден');

  const header = options.header ?? RSC_HEADER;
  const linkSelector = options.linkSelector ?? 'a[href]';
  const root: Root = createRoot(container);
  let disposed = false;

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

  async function navigate(url: string, push: boolean): Promise<void> {
    document.documentElement.setAttribute('data-angarika-navigating', '');
    try {
      const response = await window.fetch(url, {
        headers: { [header]: '1' },
        credentials: 'same-origin',
      });
      if (
        !response.ok ||
        !(response.headers.get('content-type') ?? '').includes('text/x-component')
      ) {
        window.location.assign(url);
        return;
      }

      const element: ReactNode = await createFromFetch(Promise.resolve(response));
      if (disposed) return;
      root.render(element);
      if (push) {
        window.history.pushState({ angarikaRsc: true } satisfies RscNavigationState, '', url);
      }
      const pathname = new URL(url).pathname;
      window.dispatchEvent(new CustomEvent('angarika:navigate', { detail: { pathname } }));
      options.onNavigate?.(pathname);
    } catch (error) {
      options.onError?.(error, url);
      window.location.assign(url);
    } finally {
      document.documentElement.removeAttribute('data-angarika-navigating');
    }
  }

  document.addEventListener('click', onClick);
  window.addEventListener('popstate', onPopState);
  if (!(window.history.state as RscNavigationState | null)?.angarikaRsc) {
    window.history.replaceState(
      { angarikaRsc: true } satisfies RscNavigationState,
      '',
      window.location.href,
    );
  }

  return {
    destroy: () => {
      disposed = true;
      document.removeEventListener('click', onClick);
      window.removeEventListener('popstate', onPopState);
      root.unmount();
      document.documentElement.removeAttribute('data-angarika-navigating');
    },
  };
}

export { RSC_HEADER };
