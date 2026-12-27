import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { PageRenderer } from './types.js';

/**
 * Реализация порта на `react-dom/server`. `render` можно подменить для
 * нестандартного React-совместимого рендера в строку (sync/async).
 */
export function createReactRenderer(
  render: (element: ReactElement) => string | Promise<string> = (element) =>
    renderToString(element),
): PageRenderer {
  return {
    render: (element) => {
      const html = render(element);
      if (typeof html === 'string' || html instanceof Promise) return html;
      throw new TypeError('createReactRenderer: render должен вернуть строку или Promise');
    },
  };
}
