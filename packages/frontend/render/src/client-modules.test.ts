// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountClientModules } from './client-modules.js';

afterEach(() => {
  document.body.innerHTML = '';
});

function placeholder(id: string, props: Record<string, unknown>): void {
  const node = document.createElement('div');
  node.dataset.clientModule = id;
  node.dataset.clientProps = JSON.stringify(props);
  document.body.append(node);
}

describe('mountClientModules', () => {
  it('монтирует компонент в placeholder с props', async () => {
    placeholder('widgets/counter', { start: 2 });
    const loader = vi.fn(() =>
      Promise.resolve({
        default: (props: Record<string, unknown>) =>
          createElement('span', null, `client:${String(props.start)}`),
      }),
    );

    const modules = mountClientModules({
      modules: { 'widgets/counter': '/client/widgets/counter.js' },
      loader,
      remountOnNavigate: false,
    });

    try {
      await modules.mount();
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('client:2');
      });
      expect(loader).toHaveBeenCalledWith('/client/widgets/counter.js');
    } finally {
      modules.destroy();
    }
  });

  it('перемонтирует после angarika:navigate', async () => {
    const loader = () =>
      Promise.resolve({
        default: (props: Record<string, unknown>) =>
          createElement('span', null, `client:${String(props.page)}`),
      });

    const modules = mountClientModules({
      modules: { page: '/client/page.js' },
      loader,
    });

    try {
      placeholder('page', { page: 'first' });
      await modules.mount();
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('first');
      });

      document.body.innerHTML = '';
      placeholder('page', { page: 'second' });
      window.dispatchEvent(new CustomEvent('angarika:navigate'));

      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('second');
      });
    } finally {
      modules.destroy();
    }
  });

  it('сообщает об ошибке загрузки и не падает', async () => {
    placeholder('broken', {});
    const onError = vi.fn();

    const modules = mountClientModules({
      modules: { broken: '/client/broken.js' },
      loader: () => Promise.reject(new Error('404')),
      onError,
      remountOnNavigate: false,
    });

    try {
      await modules.mount();
      expect(onError).toHaveBeenCalledTimes(1);
    } finally {
      modules.destroy();
    }
  });

  it('монтирует named-экспорт по data-client-export', async () => {
    const node = document.createElement('div');
    node.dataset.clientModule = 'widgets/named';
    node.dataset.clientExport = 'NamedCounter';
    node.dataset.clientProps = '{"value":"named"}';
    document.body.append(node);

    const modules = mountClientModules({
      modules: { 'widgets/named': '/client/widgets/named.js' },
      loader: () =>
        Promise.resolve({
          default: () => createElement('span', null, 'wrong'),
          NamedCounter: (props: Record<string, unknown>) =>
            createElement('span', null, `named:${String(props.value)}`),
        }),
      remountOnNavigate: false,
    });

    try {
      await modules.mount();
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('named:named');
      });
      expect(document.body.textContent).not.toContain('wrong');
    } finally {
      modules.destroy();
    }
  });

  it('грузит бандл один раз на несколько placeholders', async () => {
    placeholder('widgets/counter', { start: 1 });
    placeholder('widgets/counter', { start: 2 });
    const loader = vi.fn(() =>
      Promise.resolve({
        default: (props: Record<string, unknown>) =>
          createElement('span', null, `n:${String(props.start)}`),
      }),
    );

    const modules = mountClientModules({
      modules: { 'widgets/counter': '/client/widgets/counter.js' },
      loader,
      remountOnNavigate: false,
    });

    try {
      await modules.mount();
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('n:1');
        expect(document.body.textContent).toContain('n:2');
      });
      expect(loader).toHaveBeenCalledTimes(1);
    } finally {
      modules.destroy();
    }
  });

  it('mountFrom монтирует по списку из payload', async () => {
    const first = document.createElement('div');
    first.dataset.clientModule = 'widgets/a';
    const second = document.createElement('div');
    second.dataset.clientModule = 'widgets/b';
    document.body.append(first, second);

    const modules = mountClientModules({
      modules: { 'widgets/a': '/a.js', 'widgets/b': '/b.js' },
      loader: (url) =>
        Promise.resolve({
          default: (props: Record<string, unknown>) =>
            createElement('span', null, `${url}:${String(props.label)}`),
        }),
      remountOnNavigate: false,
    });

    try {
      await modules.mountFrom([
        { id: 'widgets/b', props: { label: 'bee' } },
        { id: 'widgets/a', props: { label: 'aye' } },
      ]);
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('/a.js:aye');
        expect(document.body.textContent).toContain('/b.js:bee');
      });
    } finally {
      modules.destroy();
    }
  });
});
