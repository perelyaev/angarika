import { createElement, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PageBuildError } from './errors.js';
import type { NavigationDataContext, PageLayoutModule, PageLayoutProps } from './types.js';

/**
 * Дерево для клиентской навигации (ADR 0012, срез 2).
 *
 * Без Flight-протокола: данные layout загружаются на сервере так же, как у
 * страницы, а клиент получает готовую разметку. Сами границы RSC остаются
 * следующим срезом; здесь закрывается SPA-переход без перезагрузки документа.
 */
export interface NavigationLayoutEntry {
  readonly module: PageLayoutModule;
}

export interface NavigationTreeOptions {
  readonly pathname: string;
  /** Контекст навигации: query/headers/request того перехода. */
  readonly context: NavigationDataContext;
}

/**
 * Рендерит layout-цепочку вокруг уже готовой страницы и возвращает HTML.
 *
 * `layout.data` вызывается только при навигации: в SSR layout разметочный, а
 * при переходе дерево собирается заново и получает свежие пропсы.
 */
export async function renderNavigationTree(
  page: ReactElement,
  layouts: readonly NavigationLayoutEntry[],
  options: NavigationTreeOptions,
): Promise<string> {
  let element: ReactNode = page;

  for (let index = layouts.length - 1; index >= 0; index -= 1) {
    const entry = layouts[index];
    if (entry === undefined) continue;
    const module = entry.module;

    let dataProps: unknown;
    if (module.data !== undefined) {
      try {
        dataProps = await module.data(options.context);
      } catch (error) {
        throw new PageBuildError(
          `layout data() упала: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    }

    if (dataProps !== undefined && !isRecord(dataProps)) {
      throw new PageBuildError(
        `layout data() должна вернуть объект props, получено: ${describe(dataProps)}`,
      );
    }

    const props: PageLayoutProps & Record<string, unknown> = {
      pathname: options.pathname,
      ...(isRecord(dataProps) ? dataProps : {}),
      children: element,
    };
    element = createElement(module.default as ComponentType<PageLayoutProps>, props);
  }

  return renderToStaticMarkup(element as ReactElement);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  return typeof value;
}
