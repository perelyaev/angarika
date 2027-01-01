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
  /** Клиентские placeholders страницы из payload — для `mountFrom`. */
  readonly client?: { readonly modules: readonly ClientPlaceholder[] };
}

export interface ClientPlaceholder {
  readonly id: string;
  readonly export?: string;
  readonly props: unknown;
}

export interface HeadTag {
  readonly tag: 'meta' | 'link';
  readonly attrs: Readonly<Record<string, string>>;
}

export interface ClientNavigationOptions {
  /** Заголовок фрагмента; менять не нужно, если сервер стандартный. */
  readonly header?: string;
  /** Селектор ссылок; по умолчанию все `a[href]`. */
  readonly linkSelector?: string;
  /** Предзагружать фрагмент при hover/focus ссылки; по умолчанию да. */
  readonly prefetch?: boolean;
  /** Предзагружать ссылки, попавшие во viewport; по умолчанию нет. */
  readonly prefetchViewport?: boolean;
  /** Сколько миллисекунд держать фрагмент в кеше; по умолчанию 30 секунд. */
  readonly cacheTtlMs?: number;
  /** Перехватывать GET-формы (поиск/фильтры); по умолчанию нет. */
  readonly interceptForms?: boolean;
  /** Использовать View Transitions, если браузер умеет; по умолчанию да. */
  readonly viewTransition?: boolean;
  /** Переводить фокус на заголовок/`main` после перехода; по умолчанию да. */
  readonly focus?: boolean;
  /** Селектор цели фокуса; по умолчанию `main, [role="main"], h1`. */
  readonly focusSelector?: string;
  /** Объявлять заголовок страницы через `aria-live`; по умолчанию да. */
  readonly announce?: boolean;
  /** Вызывается перед началом загрузки. */
  readonly onStart?: (url: string) => void;
  /** Вызывается после успешной подмены. */
  readonly onNavigate?: (detail: NavigateDetail) => void;
  /** Ошибка загрузки/разбора; по умолчанию — полная навигация. */
  readonly onError?: (error: unknown, url: string) => void;
}

export interface ClientNavigationHandle {
  /** Программная навигация тем же runtime'ом. */
  readonly navigate: (url: string, options?: { readonly replace?: boolean }) => Promise<void>;
  /** Сбросить кеш фрагментов (всё или конкретный URL). */
  readonly invalidate: (url?: string) => void;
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
    readonly client?: unknown;
    readonly head?: unknown;
  };
}

interface NavigationResult {
  readonly pathname: string;
  readonly html: string;
  readonly title: string;
  readonly document: boolean;
  readonly client: { readonly modules: readonly ClientPlaceholder[] };
  readonly head: readonly HeadTag[];
  /** Время попадания в кеш (ms epoch). */
  readonly cachedAt: number;
}

interface HistoryState {
  readonly angarika: true;
}

const CACHE_LIMIT = 50;

function readClient(value: unknown): { readonly modules: readonly ClientPlaceholder[] } {
  if (typeof value !== 'object' || value === null) return { modules: [] };
  const modules = (value as { modules?: unknown }).modules;
  if (!Array.isArray(modules)) return { modules: [] };

  const result: ClientPlaceholder[] = [];
  for (const entry of modules) {
    if (typeof entry !== 'object' || entry === null) continue;
    const candidate = entry as { id?: unknown; export?: unknown; props?: unknown };
    if (typeof candidate.id !== 'string') continue;
    result.push({
      id: candidate.id,
      ...(typeof candidate.export === 'string' ? { export: candidate.export } : {}),
      props: candidate.props ?? {},
    });
  }
  return { modules: result };
}

function readHead(value: unknown): readonly HeadTag[] {
  if (!Array.isArray(value)) return [];
  const result: HeadTag[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const candidate = entry as { tag?: unknown; attrs?: unknown };
    if (candidate.tag !== 'meta' && candidate.tag !== 'link') continue;
    if (typeof candidate.attrs !== 'object' || candidate.attrs === null) continue;
    const attrs: Record<string, string> = {};
    for (const [key, attr] of Object.entries(candidate.attrs)) {
      if (typeof attr === 'string') attrs[key] = attr;
    }
    result.push({ tag: candidate.tag, attrs });
  }
  return result;
}

export function mountClientNavigation(
  options: ClientNavigationOptions = {},
): ClientNavigationHandle {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('mountClientNavigation: нужен браузер');
  }

  const header = options.header ?? NAVIGATION_HEADER;
  const linkSelector = options.linkSelector ?? 'a[href]';
  const prefetchEnabled = options.prefetch !== false;
  const viewportPrefetchEnabled = options.prefetchViewport === true;
  const cacheTtlMs = options.cacheTtlMs ?? 30_000;
  const formsEnabled = options.interceptForms === true;
  const viewTransitionEnabled = options.viewTransition !== false;
  const focusEnabled = options.focus !== false;
  const announceEnabled = options.announce !== false;
  const focusSelector = options.focusSelector ?? 'main, [role="main"], h1';
  const scrollPositions = new Map<string, number>();
  const cache = new Map<string, NavigationResult>();
  const inFlight = new Map<string, Promise<NavigationResult>>();
  let controller: AbortController | null = null;
  let disposed = false;
  const observed = new WeakSet<Element>();
  let viewportObserver: IntersectionObserver | null = null;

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
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.pathname === window.location.pathname && url.search === window.location.search) {
      return null;
    }
    return url.href;
  }

  function observeLinks(): void {
    if (!viewportPrefetchEnabled || viewportObserver === null) return;
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>(linkSelector)) {
      if (observed.has(anchor)) continue;
      observed.add(anchor);
      viewportObserver.observe(anchor);
    }
  }

  function setupViewportPrefetch(): void {
    if (!viewportPrefetchEnabled || typeof IntersectionObserver === 'undefined') return;
    viewportObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          viewportObserver?.unobserve(entry.target);
          const url = eligibleUrl(entry.target);
          if (url !== null) void load(url).catch(() => undefined);
        }
      },
      { rootMargin: '200px' },
    );
    observeLinks();
  }

  function onClick(event: MouseEvent): void {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const url = eligibleUrl(event.target);
    if (url === null) return;

    event.preventDefault();
    void navigate(url, true);
  }

  function onSubmit(event: SubmitEvent): void {
    if (!formsEnabled || event.defaultPrevented || disposed) return;
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    const method = (form.getAttribute('method') ?? 'get').toLowerCase();
    if (method !== 'get') return;
    if (form.dataset.angarikaNav === 'false') return;
    if (form.target !== '' && form.target !== '_self') return;

    const submitter = event.submitter instanceof HTMLElement ? event.submitter : null;
    const action =
      submitter?.getAttribute('formaction') ?? form.getAttribute('action') ?? window.location.href;
    const url = new URL(action, window.location.href);
    if (url.origin !== window.location.origin) return;
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

    let data: FormData;
    try {
      data = new FormData(form, submitter);
    } catch {
      data = new FormData(form);
    }
    url.search = new URLSearchParams(
      [...data.entries()].map(([key, value]) => [key, value instanceof File ? value.name : value]),
    ).toString();

    if (url.pathname === window.location.pathname && url.search === window.location.search) return;
    event.preventDefault();
    void navigate(url.href, true);
  }

  function onPrefetch(event: Event): void {
    if (!prefetchEnabled || disposed) return;
    const url = eligibleUrl(event.target);
    if (url !== null) void load(url).catch(() => undefined);
  }

  function onPopState(): void {
    if (disposed) return;
    void navigate(window.location.href, false);
  }

  async function load(url: string): Promise<NavigationResult> {
    const cached = cache.get(url);
    if (cached !== undefined) {
      // TTL 0 означает «кеш выключен»: повторный переход всегда идёт в сеть,
      // иначе результат зависел бы от того, попали ли два вызова в одну мс.
      if (cacheTtlMs > 0 && Date.now() - cached.cachedAt < cacheTtlMs) return cached;
      cache.delete(url);
    }

    const pending = inFlight.get(url);
    if (pending !== undefined) return pending;

    const task = (async () => {
      const response = await window.fetch(url, {
        headers: { [header]: '1' },
        credentials: 'same-origin',
      });
      if (
        !response.ok ||
        !(response.headers.get('content-type') ?? '').includes('application/json')
      ) {
        throw new Error(`Навигация: неожиданный ответ ${String(response.status)}`);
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
        throw new Error('Навигация: некорректный payload');
      }

      const result: NavigationResult = {
        pathname: data.pathname,
        html: data.html,
        title: data.title,
        document: Boolean(data.document),
        client: readClient(data.client),
        head: readHead(data.head),
        cachedAt: Date.now(),
      };
      cache.set(url, result);
      if (cache.size > CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      return result;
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

    const from = window.location.pathname + window.location.search;
    scrollPositions.set(from, window.scrollY);
    document.documentElement.setAttribute('data-angarika-navigating', '');
    options.onStart?.(url);
    window.dispatchEvent(new CustomEvent('angarika:navigate-start', { detail: { url } }));

    try {
      const result = await load(url);
      if (current.signal.aborted) return;

      const commit = (): void => {
        applyHead(result.head);
        applyContent(result.html, result.title, result.document);
        if (push) {
          window.history.pushState({ angarika: true } satisfies HistoryState, '', url);
        }
        document.title = result.title;

        const detail: NavigateDetail = {
          pathname: result.pathname,
          title: result.title,
          client: result.client,
        };
        window.dispatchEvent(new CustomEvent<NavigateDetail>('angarika:navigate', { detail }));
        options.onNavigate?.(detail);

        const saved = scrollPositions.get(new URL(url).pathname + new URL(url).search);
        if (!push && saved !== undefined) window.scrollTo(0, saved);
        else window.scrollTo(0, 0);

        const hash = new URL(url).hash;
        if (hash !== '') scrollToHash(hash);

        if (focusEnabled) focusPage();
        if (announceEnabled) announce(result.title);
        observeLinks();
      };

      const transition =
        viewTransitionEnabled && typeof document.startViewTransition === 'function'
          ? document.startViewTransition.bind(document)
          : undefined;
      if (transition !== undefined) {
        try {
          await transition(commit).finished;
        } catch (error) {
          // Новый переход отменяет предыдущий: его AbortError — не сбой.
          if ((error as { readonly name?: unknown }).name === 'AbortError') return;
          throw error;
        }
      } else {
        commit();
      }

      window.dispatchEvent(new CustomEvent('angarika:navigate-end', { detail: { url } }));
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

  function applyHead(tags: readonly HeadTag[]): void {
    for (const { tag, attrs } of tags) {
      const key = tag === 'meta' ? (attrs.name === undefined ? 'property' : 'name') : 'rel';
      const keyValue = attrs[key];
      if (keyValue === undefined) continue;
      const escaped =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(keyValue)
          : keyValue.replaceAll('"', '\\"');
      const selector = `${tag}[${key}="${escaped}"]`;
      let element = document.head.querySelector<HTMLElement>(selector);
      if (element === null) {
        element = document.createElement(tag);
        element.setAttribute(key, keyValue);
        document.head.append(element);
      }
      for (const [name, value] of Object.entries(attrs)) {
        if (element.getAttribute(name) !== value) element.setAttribute(name, value);
      }
    }
  }

  function focusPage(): void {
    const target = document.querySelector<HTMLElement>(focusSelector);
    if (target === null) return;
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  }

  function announce(title: string): void {
    let announcer = document.querySelector<HTMLElement>('[data-angarika-announcer]');
    if (announcer === null) {
      announcer = document.createElement('div');
      announcer.dataset.angarikaAnnouncer = '';
      announcer.setAttribute('role', 'status');
      announcer.setAttribute('aria-live', 'polite');
      Object.assign(announcer.style, {
        position: 'absolute',
        width: '1px',
        height: '1px',
        margin: '-1px',
        padding: '0',
        overflow: 'hidden',
        clip: 'rect(0 0 0 0)',
        whiteSpace: 'nowrap',
        border: '0',
      });
      document.body.append(announcer);
    }
    announcer.textContent = title;
  }

  function scrollToHash(hash: string): void {
    let target: Element | null;
    try {
      target = document.querySelector(hash);
    } catch {
      return;
    }
    if (target instanceof HTMLElement && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView();
    }
  }

  document.addEventListener('click', onClick);
  if (formsEnabled) document.addEventListener('submit', onSubmit as EventListener);
  if (prefetchEnabled) {
    document.addEventListener('pointerover', onPrefetch);
    document.addEventListener('focusin', onPrefetch);
  }
  setupViewportPrefetch();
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
    navigate: async (url, navigateOptions = {}) => {
      const target = new URL(url, window.location.href);
      if (target.origin !== window.location.origin) {
        window.location.assign(target.href);
        return;
      }
      await navigate(target.href, navigateOptions.replace !== true);
    },
    invalidate: (url) => {
      if (url === undefined) {
        cache.clear();
        inFlight.clear();
        return;
      }
      const absolute = new URL(url, window.location.href).href;
      cache.delete(absolute);
      inFlight.delete(absolute);
    },
    destroy: () => {
      disposed = true;
      controller?.abort();
      controller = null;
      document.removeEventListener('click', onClick);
      document.removeEventListener('submit', onSubmit as EventListener);
      document.removeEventListener('pointerover', onPrefetch);
      document.removeEventListener('focusin', onPrefetch);
      window.removeEventListener('popstate', onPopState);
      viewportObserver?.disconnect();
      document.documentElement.removeAttribute('data-angarika-navigating');
    },
  };
}

export { NAVIGATION_HEADER };
