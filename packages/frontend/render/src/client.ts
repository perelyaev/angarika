import { NAVIGATION_HEADER } from './navigation-header.js';

/**
 * Клиентский runtime навигации (ADR 0012, срез 3).
 *
 * Перехватывает обычные ссылки, запрашивает фрагмент с
 * `x-angarika-navigation: 1`, подменяет разметку и обновляет history.
 * Ни React, ни гидратации: после swap клиентские модули монтирует
 * потребитель по событию `angarika:navigate`.
 */
export interface NavigateDetail {
  readonly pathname: string;
  readonly title: string;
}

export interface ClientNavigationOptions {
  /** Заголовок фрагмента; менять не нужно, если сервер стандартный. */
  readonly header?: string;
  /** Селектор ссылок; по умолчанию все `a[href]`. */
  readonly linkSelector?: string;
  /** Вызывается после успешной подмены. */
  readonly onNavigate?: (detail: NavigateDetail) => void;
  /** Ошибка загрузки/разбора; по умолчанию — полная навигация. */
  readonly onError?: (error: unknown, url: string) => void;
}

export interface ClientNavigationHandle {
  /** Снимает обработчики и абортит текущий запрос. */
  readonly destroy: () => void;
}

interface NavigationPayload {
  readonly ok: unknown;
  readonly data?: {
    readonly pathname?: unknown;
    readonly html?: unknown;
    readonly title?: unknown;
    readonly document?: unknown;
  };
}

interface HistoryState {
  readonly angarika: true;
}

export function mountClientNavigation(
  options: ClientNavigationOptions = {},
): ClientNavigationHandle {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('mountClientNavigation: нужен браузер');
  }

  const header = options.header ?? NAVIGATION_HEADER;
  const linkSelector = options.linkSelector ?? 'a[href]';
  const scrollPositions = new Map<string, number>();
  let controller: AbortController | null = null;
  let disposed = false;

  function onClick(event: MouseEvent): void {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest<HTMLAnchorElement>(linkSelector);
    if (anchor === null) return;
    if (anchor.target !== '' && anchor.target !== '_self') return;
    if (anchor.hasAttribute('download')) return;
    if (anchor.dataset.angarikaNav === 'false') return;

    const href = anchor.getAttribute('href');
    if (href === null || href === '' || href.startsWith('#')) return;

    const url = new URL(href, window.location.href);
    if (url.origin !== window.location.origin) return;
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
    if (url.pathname === window.location.pathname && url.search === window.location.search) {
      return;
    }

    event.preventDefault();
    void navigate(url.href, true);
  }

  function onPopState(): void {
    if (disposed) return;
    void navigate(window.location.href, false);
  }

  async function navigate(url: string, push: boolean): Promise<void> {
    controller?.abort();
    const current = new AbortController();
    controller = current;

    const from = window.location.pathname + window.location.search;
    scrollPositions.set(from, window.scrollY);
    document.documentElement.setAttribute('data-angarika-navigating', '');

    try {
      const response = await window.fetch(url, {
        headers: { [header]: '1' },
        credentials: 'same-origin',
        signal: current.signal,
      });
      if (
        !response.ok ||
        !(response.headers.get('content-type') ?? '').includes('application/json')
      ) {
        window.location.assign(url);
        return;
      }

      const payload = (await response.json()) as NavigationPayload;
      const data = payload.data;
      if (
        payload.ok !== true ||
        data === undefined ||
        typeof data.pathname !== 'string' ||
        typeof data.html !== 'string' ||
        typeof data.title !== 'string'
      ) {
        window.location.assign(url);
        return;
      }

      applyContent(data.html, data.title, data.document === true);
      if (push) {
        window.history.pushState({ angarika: true } satisfies HistoryState, '', url);
      }

      const detail: NavigateDetail = { pathname: data.pathname, title: data.title };
      window.dispatchEvent(new CustomEvent<NavigateDetail>('angarika:navigate', { detail }));
      options.onNavigate?.(detail);

      const saved = scrollPositions.get(new URL(url).pathname + new URL(url).search);
      if (!push && saved !== undefined) window.scrollTo(0, saved);
      else window.scrollTo(0, 0);
      // Некоторые окружения (и jsdom) пересоздают head при pushState —
      // заголовок фиксируем после смены history.
      document.title = data.title;
    } catch (error) {
      if (current.signal.aborted) return;
      options.onError?.(error, url);
      window.location.assign(url);
    } finally {
      if (controller === current) controller = null;
      document.documentElement.removeAttribute('data-angarika-navigating');
    }
  }

  function applyContent(html: string, title: string, isDocument: boolean): void {
    if (!isDocument) {
      document.body.innerHTML = html;
      document.title = title;
      return;
    }

    const parsed = new DOMParser().parseFromString(html, 'text/html');

    const bodyClass = parsed.body.className;
    if (bodyClass !== '') document.body.className = bodyClass;
    document.body.replaceChildren(...[...parsed.body.childNodes]);
    document.title = title;
  }

  document.addEventListener('click', onClick);
  window.addEventListener('popstate', onPopState);

  // Текущая запись должна быть помечена, чтобы popstate после перезагрузки
  // не считался переходом из чужой истории.
  if (!(window.history.state as HistoryState | null)?.angarika) {
    window.history.replaceState(
      { angarika: true } satisfies HistoryState,
      '',
      window.location.href,
    );
  }

  return {
    destroy: () => {
      disposed = true;
      controller?.abort();
      controller = null;
      document.removeEventListener('click', onClick);
      window.removeEventListener('popstate', onPopState);
      document.documentElement.removeAttribute('data-angarika-navigating');
    },
  };
}

export { NAVIGATION_HEADER };
