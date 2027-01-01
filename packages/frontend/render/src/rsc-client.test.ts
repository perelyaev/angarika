// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  render: vi.fn(),
  unmount: vi.fn(),
  createFromFetch: vi.fn(() => Promise.resolve('TREE')),
}));

vi.mock('react-dom/client', () => ({
  createRoot: () => ({ render: mocks.render, unmount: mocks.unmount }),
}));

vi.mock('react-server-dom-webpack/client.browser', () => ({
  createFromFetch: mocks.createFromFetch,
  default: { createFromFetch: mocks.createFromFetch },
}));

import { mountRscNavigation } from './rsc-client.js';

function response(): Response {
  return new Response('flight', {
    status: 200,
    headers: { 'content-type': 'text/x-component; charset=utf-8' },
  });
}

describe('RSC-навигация', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app">old</div>';
    window.history.replaceState(null, '', '/');
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    mocks.render.mockClear();
    mocks.unmount.mockClear();
    mocks.createFromFetch.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('рендерит Flight-дерево в контейнер и обновляет history', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(response());
    const container = document.querySelector('#app');
    if (container === null) throw new Error('нет контейнера');

    const navigation = mountRscNavigation({ container });
    try {
      const anchor = document.createElement('a');
      anchor.href = '/rsc-page';
      anchor.textContent = 'go';
      document.body.append(anchor);

      anchor.click();
      await vi.waitFor(() => {
        expect(mocks.render).toHaveBeenCalledWith('TREE');
      });
      expect(mocks.createFromFetch).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe('/rsc-page');
    } finally {
      navigation.destroy();
    }
  });

  it('игнорирует внешние ссылки и data-angarika-nav=false', () => {
    const fetchMock = vi.spyOn(window, 'fetch');
    const container = document.querySelector('#app');
    if (container === null) throw new Error('нет контейнера');

    const navigation = mountRscNavigation({ container });
    try {
      const external = document.createElement('a');
      external.href = 'https://example.com/x';
      external.addEventListener('click', (event) => {
        event.preventDefault();
      });
      document.body.append(external);
      external.click();

      const off = document.createElement('a');
      off.href = '/off';
      off.dataset.angarikaNav = 'false';
      off.addEventListener('click', (event) => {
        event.preventDefault();
      });
      document.body.append(off);
      off.click();

      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      navigation.destroy();
    }
  });

  it('кеширует Flight-дерево и переиспользует его', async () => {
    const fetchMock = vi.spyOn(window, 'fetch').mockResolvedValue(response());
    const container = document.querySelector('#app');
    if (container === null) throw new Error('нет контейнера');

    const navigation = mountRscNavigation({ container });
    try {
      await navigation.navigate('/cached');
      await navigation.navigate('/cached');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(mocks.render).toHaveBeenCalledTimes(2);
    } finally {
      navigation.destroy();
    }
  });

  it('prefetch по hover грузит payload без рендера', async () => {
    const fetchMock = vi.spyOn(window, 'fetch').mockResolvedValue(response());
    const container = document.querySelector('#app');
    if (container === null) throw new Error('нет контейнера');

    const navigation = mountRscNavigation({ container });
    try {
      const anchor = document.createElement('a');
      anchor.href = '/prefetch';
      document.body.append(anchor);
      anchor.dispatchEvent(new Event('pointerover', { bubbles: true }));

      await vi.waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
      expect(mocks.render).not.toHaveBeenCalled();
    } finally {
      navigation.destroy();
    }
  });

  it('сообщает о старте навигации', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(response());
    const container = document.querySelector('#app');
    if (container === null) throw new Error('нет контейнера');
    const onStart = vi.fn();

    const navigation = mountRscNavigation({ container, onStart });
    try {
      await navigation.navigate('/started');
      expect(onStart).toHaveBeenCalledWith('http://localhost:3000/started');
    } finally {
      navigation.destroy();
    }
  });

  it("монтирует клиентские placeholder'ы из RSC-дерева", async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(response());
    const container = document.querySelector('#app');
    if (container === null) throw new Error('нет контейнера');
    mocks.render.mockImplementation(() => {
      container.innerHTML = '<div data-client-module="widgets/x"></div>';
    });
    const loader = vi.fn(() => Promise.resolve({ default: () => null }));

    const navigation = mountRscNavigation({
      container,
      clientModules: { 'widgets/x': '/client/widgets/x.js' },
      clientLoader: loader,
    });
    try {
      await navigation.navigate('/with-client');
      await vi.waitFor(() => {
        expect(loader).toHaveBeenCalledWith('/client/widgets/x.js');
      });
    } finally {
      navigation.destroy();
    }
  });
  it('ставит webpack-шим и предзагружает клиентский чанк', async () => {
    vi.spyOn(window, 'fetch').mockResolvedValue(response());
    const container = document.querySelector('#app');
    if (container === null) throw new Error('нет контейнера');
    const loader = vi.fn(() => Promise.resolve({ default: () => null }));

    const navigation = mountRscNavigation({
      container,
      clientModules: { 'widgets/counter': '/client/widgets/counter.js' },
      clientLoader: loader,
    });
    try {
      await navigation.navigate('/client-refs');
      const scope = globalThis as unknown as {
        __webpack_require__?: (id: string) => unknown;
        __webpack_chunk_load__?: (chunk: string) => Promise<unknown>;
      };
      expect(typeof scope.__webpack_require__).toBe('function');
      expect(typeof scope.__webpack_chunk_load__).toBe('function');
      expect(loader).toHaveBeenCalledWith('/client/widgets/counter.js');
    } finally {
      navigation.destroy();
    }
  });
});
