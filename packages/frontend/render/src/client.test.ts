// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountClientNavigation, type NavigateDetail } from './client.js';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function link(href: string, text = 'link'): HTMLAnchorElement {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.textContent = text;
  document.body.append(anchor);
  return anchor;
}

describe('клиентская навигация', () => {
  let restoreUrl: string;

  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    restoreUrl = window.location.href;
    document.body.innerHTML = '<main>old</main>';
    document.title = 'Old';
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    window.history.replaceState(null, '', restoreUrl);
    vi.restoreAllMocks();
  });

  it('подменяет body и обновляет title/history', async () => {
    const fetchMock = vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: { pathname: '/new', html: '<main>new</main>', title: 'New', document: false },
      }),
    );

    const navigation = mountClientNavigation();
    try {
      link('/new').click();
      await vi.waitFor(() => {
        expect(document.body.innerHTML).toContain('new');
        expect(document.title).toBe('New');
      });

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/new'),
        expect.objectContaining({ headers: { 'x-angarika-navigation': '1' } }),
      );
      expect(document.title).toBe('New');
      expect(window.location.pathname).toBe('/new');
      expect(window.history.state).toMatchObject({ angarika: true });
    } finally {
      navigation.destroy();
    }
  });

  it('заменяет body из полного документа', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: {
          pathname: '/doc',
          html: '<html><body class="dark"><main>doc</main></body></html>',
          title: 'Doc',
          document: true,
        },
      }),
    );

    const navigation = mountClientNavigation();
    try {
      link('/doc').click();
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('doc');
      });
      expect(document.body.className).toBe('dark');
    } finally {
      navigation.destroy();
    }
  });

  it('не перехватывает внешние ссылки, target, download и модификаторы', () => {
    const fetchMock = vi.spyOn(window, 'fetch');
    const navigation = mountClientNavigation();
    try {
      link('https://example.com/x').click();
      const download = link('/down');
      download.setAttribute('download', '');
      download.click();

      const modified = link('/ctrl');
      modified.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));

      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      navigation.destroy();
    }
  });

  it('уважает data-angarika-nav="false"', () => {
    const fetchMock = vi.spyOn(window, 'fetch');
    const navigation = mountClientNavigation();
    try {
      const anchor = link('/off');
      anchor.dataset.angarikaNav = 'false';
      anchor.click();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      navigation.destroy();
    }
  });

  it('prefetch загружает фрагмент один раз и переиспользует его', async () => {
    const fetchMock = vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: { pathname: '/prefetch', html: '<main>prefetch</main>', title: 'P', document: false },
      }),
    );

    const navigation = mountClientNavigation();
    try {
      const anchor = link('/prefetch');
      anchor.dispatchEvent(new Event('pointerover', { bubbles: true }));
      await vi.waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });

      anchor.click();
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('prefetch');
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      navigation.destroy();
    }
  });

  it('использует View Transition, если браузер её поддерживает', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: { pathname: '/vt', html: '<main>vt</main>', title: 'VT', document: false },
      }),
    );

    const startViewTransition = vi.fn((callback: () => void) => {
      callback();
      return { finished: Promise.resolve() };
    });
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      value: startViewTransition,
    });

    const navigation = mountClientNavigation();
    try {
      link('/vt').click();
      await vi.waitFor(() => {
        expect(startViewTransition).toHaveBeenCalledTimes(1);
      });
    } finally {
      navigation.destroy();
      Reflect.deleteProperty(document, 'startViewTransition');
    }
  });

  it('игнорирует AbortError отменённого ViewTransition', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: {
          pathname: '/aborted',
          html: '<main>aborted</main>',
          title: 'Aborted',
          document: false,
        },
      }),
    );
    const startViewTransition = vi.fn((callback: () => void) => {
      callback();
      return {
        finished: Promise.reject(Object.assign(new Error('skipped'), { name: 'AbortError' })),
      };
    });
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      value: startViewTransition,
    });

    const navigation = mountClientNavigation();
    try {
      link('/aborted').click();
      await vi.waitFor(() => {
        expect(startViewTransition).toHaveBeenCalledTimes(1);
        expect(window.location.pathname).toBe('/aborted');
      });
    } finally {
      navigation.destroy();
      Reflect.deleteProperty(document, 'startViewTransition');
    }
  });

  it('шлёт navigate-start и navigate-end', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: { pathname: '/events', html: '<main>events</main>', title: 'E', document: false },
      }),
    );

    const events: string[] = [];
    const start = (): void => {
      events.push('start');
    };
    const end = (): void => {
      events.push('end');
    };
    window.addEventListener('angarika:navigate-start', start);
    window.addEventListener('angarika:navigate-end', end);

    const navigation = mountClientNavigation({ viewTransition: false });
    try {
      link('/events').click();
      await vi.waitFor(() => {
        expect(events).toEqual(['start', 'end']);
      });
    } finally {
      navigation.destroy();
      window.removeEventListener('angarika:navigate-start', start);
      window.removeEventListener('angarika:navigate-end', end);
    }
  });

  it('шлёт событие angarika:navigate и вызывает onNavigate', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: { pathname: '/event', html: '<main>event</main>', title: 'Event', document: false },
      }),
    );

    const seen: NavigateDetail[] = [];
    window.addEventListener('angarika:navigate', (event) => {
      seen.push((event as CustomEvent<NavigateDetail>).detail);
    });

    const navigation = mountClientNavigation({ onNavigate: (detail) => seen.push(detail) });
    try {
      link('/event').click();
      await vi.waitFor(() => {
        expect(seen).toHaveLength(2);
      });
      expect(seen[0]).toMatchObject({ pathname: '/event', title: 'Event' });
    } finally {
      navigation.destroy();
    }
  });

  it('передаёт client-модули в angarika:navigate', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: {
          pathname: '/with-client',
          html: '<main>x</main>',
          title: 'C',
          document: false,
          client: { modules: [{ id: 'widgets/counter', export: 'Counter', props: { start: 1 } }] },
        },
      }),
    );

    const seen: NavigateDetail[] = [];
    window.addEventListener('angarika:navigate', (event) => {
      seen.push((event as CustomEvent<NavigateDetail>).detail);
    });

    const navigation = mountClientNavigation({ viewTransition: false });
    try {
      link('/with-client').click();
      await vi.waitFor(() => {
        expect(seen).toHaveLength(1);
      });
      expect(seen[0]?.client?.modules).toEqual([
        { id: 'widgets/counter', export: 'Counter', props: { start: 1 } },
      ]);
    } finally {
      navigation.destroy();
    }
  });

  it('переводит фокус и объявляет заголовок', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: {
          pathname: '/focus',
          html: '<main>focus target</main>',
          title: 'Focus page',
          document: false,
        },
      }),
    );

    const navigation = mountClientNavigation({ viewTransition: false });
    try {
      link('/focus').click();
      await vi.waitFor(() => {
        expect(document.activeElement?.tagName).toBe('MAIN');
      });
      expect(document.activeElement?.getAttribute('tabindex')).toBe('-1');
      expect(document.querySelector('[data-angarika-announcer]')?.textContent).toBe('Focus page');
    } finally {
      navigation.destroy();
    }
  });

  it('focus: false оставляет активный элемент', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: { pathname: '/nofocus', html: '<main>x</main>', title: 'No', document: false },
      }),
    );

    const navigation = mountClientNavigation({
      viewTransition: false,
      focus: false,
      announce: false,
    });
    try {
      link('/nofocus').click();
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('x');
      });
      expect(document.querySelector('[data-angarika-announcer]')).toBeNull();
    } finally {
      navigation.destroy();
    }
  });

  it('обновляет meta и canonical из head payload', async () => {
    document.head.innerHTML = '<meta name="description" content="old" />';
    vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: {
          pathname: '/meta',
          html: '<main>meta</main>',
          title: 'Meta',
          document: false,
          head: [
            { tag: 'meta', attrs: { name: 'description', content: 'new' } },
            { tag: 'meta', attrs: { property: 'og:title', content: 'OG Meta' } },
            {
              tag: 'link',
              attrs: { rel: 'canonical', href: 'https://example.test/meta' },
            },
          ],
        },
      }),
    );

    const navigation = mountClientNavigation({ viewTransition: false });
    try {
      link('/meta').click();
      await vi.waitFor(() => {
        expect(
          document.head.querySelector('meta[name="description"]')?.getAttribute('content'),
        ).toBe('new');
      });
      expect(
        document.head.querySelector('meta[property="og:title"]')?.getAttribute('content'),
      ).toBe('OG Meta');
      expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
        'https://example.test/meta',
      );
    } finally {
      navigation.destroy();
    }
  });

  it('программная navigate обновляет контент и history', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: { pathname: '/program', html: '<main>program</main>', title: 'P', document: false },
      }),
    );

    const navigation = mountClientNavigation({ viewTransition: false, focus: false });
    try {
      await navigation.navigate('/program');
      expect(document.body.textContent).toContain('program');
      expect(window.location.pathname).toBe('/program');
    } finally {
      navigation.destroy();
    }
  });

  it('invalidate сбрасывает кеш конкретного URL', async () => {
    const fetchMock = vi
      .spyOn(window, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          data: { pathname: '/cache', html: '<main>one</main>', title: '1', document: false },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          data: { pathname: '/cache', html: '<main>two</main>', title: '2', document: false },
        }),
      );

    const navigation = mountClientNavigation({ viewTransition: false, focus: false });
    try {
      await navigation.navigate('/cache');
      expect(document.body.textContent).toContain('one');
      navigation.invalidate('/cache');
      await navigation.navigate('/cache');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(document.body.textContent).toContain('two');
    } finally {
      navigation.destroy();
    }
  });

  it('cacheTtlMs: 0 не переиспользует кеш фрагмента', async () => {
    const fetchMock = vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: { pathname: '/ttl', html: '<main>ttl</main>', title: 'T', document: false },
      }),
    );

    const navigation = mountClientNavigation({
      viewTransition: false,
      focus: false,
      cacheTtlMs: 0,
    });
    try {
      await navigation.navigate('/ttl');
      await navigation.navigate('/ttl');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      navigation.destroy();
    }
  });

  it('interceptForms превращает GET-форму в навигацию', async () => {
    const fetchMock = vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: {
          pathname: '/search',
          html: '<main>search</main>',
          title: 'Search',
          document: false,
        },
      }),
    );

    const navigation = mountClientNavigation({
      viewTransition: false,
      focus: false,
      interceptForms: true,
    });
    try {
      const form = document.createElement('form');
      form.method = 'get';
      form.action = '/search';
      const input = document.createElement('input');
      input.name = 'q';
      input.value = 'docs';
      form.append(input);
      document.body.append(form);

      const event = new Event('submit', { bubbles: true, cancelable: true });
      form.dispatchEvent(event);

      await vi.waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
      expect(event.defaultPrevented).toBe(true);
      await vi.waitFor(() => {
        expect(window.location.pathname).toBe('/search');
      });
      expect(window.location.search).toBe('?q=docs');
    } finally {
      navigation.destroy();
    }
  });

  it('скроллит к hash-цели после перехода', async () => {
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: {
          pathname: '/doc',
          html: '<main><h2 id="sec">Section</h2></main>',
          title: 'Doc',
          document: false,
        },
      }),
    );

    const navigation = mountClientNavigation({ viewTransition: false, focus: false });
    try {
      await navigation.navigate('/doc#sec');
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      navigation.destroy();
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('prefetchViewport грузит фрагмент для попавшей в экран ссылки', async () => {
    class FakeObserver {
      static callback: IntersectionObserverCallback | undefined;
      static instance: FakeObserver | undefined;
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
      constructor(callback: IntersectionObserverCallback) {
        FakeObserver.callback = callback;
        FakeObserver.instance = this;
      }
    }
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    const fetchMock = vi.spyOn(window, 'fetch').mockResolvedValue(
      jsonResponse({
        ok: true,
        data: {
          pathname: '/later',
          html: '<main>later</main>',
          title: 'Later',
          document: false,
        },
      }),
    );

    const navigation = mountClientNavigation({ viewTransition: false, prefetchViewport: true });
    try {
      const anchor = link('/later');
      if (FakeObserver.callback === undefined || FakeObserver.instance === undefined) {
        throw new Error('наблюдатель не создан');
      }
      FakeObserver.callback(
        [{ isIntersecting: true, target: anchor } as unknown as IntersectionObserverEntry],
        FakeObserver.instance as unknown as IntersectionObserver,
      );
      await vi.waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
      expect(FakeObserver.instance.unobserve).toHaveBeenCalledWith(anchor);
    } finally {
      navigation.destroy();
      vi.unstubAllGlobals();
    }
  });

  it('делает полную навигацию при ошибке', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(new Response('bad', { status: 500 }));
    const assign = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        assign,
        pathname: '/',
        search: '',
        href: restoreUrl,
        origin: window.location.origin,
      },
    });

    const navigation = mountClientNavigation();
    try {
      link('/boom').click();
      await vi.waitFor(() => {
        expect(assign).toHaveBeenCalled();
      });
    } finally {
      navigation.destroy();
    }
  });
});
