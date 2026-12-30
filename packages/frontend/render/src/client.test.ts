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
