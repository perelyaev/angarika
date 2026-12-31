import { createElement, type ComponentType } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { deserializeClientProps } from './client-props.js';

export interface ClientModulesOptions {
  /** id модуля → URL бандла из `manifest.client.modules`. */
  readonly modules: Readonly<Record<string, string>> | ((id: string) => string | undefined);
  /** Загрузчик для тестов/кастомных бандлов; по умолчанию динамический import. */
  readonly loader?: (url: string) => Promise<ClientModuleExports>;
  /** Где искать placeholders; по умолчанию `document`. */
  readonly root?: ParentNode;
  /** Перемонтировать после клиентской навигации; по умолчанию да. */
  readonly remountOnNavigate?: boolean;
  readonly onError?: (error: unknown, id: string) => void;
}

export interface ClientModuleExports {
  readonly default?: ComponentType<Record<string, unknown>>;
  readonly [name: string]: unknown;
}

export interface ClientModulesHandle {
  /** Смонтировать все ещё не смонтированные placeholders. */
  readonly mount: () => Promise<void>;
  readonly destroy: () => void;
}

const MODULE_SELECTOR = '[data-client-module]';

/**
 * Монтирует клиентские модули из клиентского графа (`'use client'`).
 *
 * Сервер отдаёт `<ClientModule id="…" props={…}>`; здесь бандл грузится по
 * URL из `manifest.client`, props читаются из `data-client-props`, React
 * рендерит компонент в placeholder. Гидратации нет: серверный fallback
 * заменяется клиентским деревом.
 */
export function mountClientModules(options: ClientModulesOptions): ClientModulesHandle {
  const container = options.root ?? document;
  const remount = options.remountOnNavigate !== false;
  const roots = new Map<Element, Root>();
  const loaded = new Map<string, Promise<ClientModuleExports>>();
  const lifecycle: { disposed: boolean } = { disposed: false };

  const isDisposed = (): boolean => lifecycle.disposed;

  function resolveUrl(id: string): string | undefined {
    return typeof options.modules === 'function' ? options.modules(id) : options.modules[id];
  }

  async function mount(): Promise<void> {
    if (isDisposed()) return;

    for (const element of container.querySelectorAll<HTMLElement>(MODULE_SELECTOR)) {
      if (roots.has(element)) continue;
      const id = element.dataset.clientModule;
      if (id === undefined || id === '') continue;
      const url = resolveUrl(id);
      if (url === undefined) continue;

      let props: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(element.dataset.clientProps ?? '{}');
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          const restored = deserializeClientProps(parsed);
          if (typeof restored === 'object' && restored !== null && !Array.isArray(restored)) {
            props = restored as Record<string, unknown>;
          }
        }
      } catch {
        props = {};
      }

      try {
        const loader =
          options.loader ??
          ((moduleUrl: string) =>
            import(/* @vite-ignore */ moduleUrl) as Promise<
              {
                readonly default?: ComponentType<Record<string, unknown>>;
              } & Record<string, unknown>
            >);
        let pending = loaded.get(url);
        if (pending === undefined) {
          pending = loader(url);
          loaded.set(url, pending);
          // Ошибка загрузки не должна кешироваться: повторная навигация
          // попробует снова.
          pending.catch(() => {
            loaded.delete(url);
          });
        }
        const module = await pending;
        if (isDisposed() || !element.isConnected) continue;
        const exportName = element.dataset.clientExport;
        const component = exportName === undefined ? module.default : module[exportName];
        if (typeof component !== 'function') {
          throw new Error(
            exportName === undefined
              ? `Клиентский модуль ${id} не экспортирует default-компонент`
              : `Клиентский модуль ${id} не экспортирует компонент ${exportName}`,
          );
        }
        const hydrate = element.dataset.clientHydrate === '1';
        const elementTree = createElement(
          component as ComponentType<Record<string, unknown>>,
          props,
        );
        const root = hydrate ? hydrateRoot(element, elementTree) : createRoot(element);
        roots.set(element, root);
        if (!hydrate) root.render(elementTree);
      } catch (error) {
        options.onError?.(error, id);
      }
    }
  }

  function onNavigate(): void {
    void mount();
  }

  if (remount) window.addEventListener('angarika:navigate', onNavigate);

  return {
    mount,
    destroy: () => {
      lifecycle.disposed = true;
      if (remount) window.removeEventListener('angarika:navigate', onNavigate);
      for (const root of roots.values()) root.unmount();
      roots.clear();
    },
  };
}
