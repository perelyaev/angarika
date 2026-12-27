import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { PageRenderer } from './types.js';

/**
 * Реализация порта на `react-dom/server`. `render` можно подменить для
 * нестандартного React-совместимого рендера (например, стриминга).
 */
export function createReactRenderer(
  render: (element: ReactElement) => string | Promise<string> = (element) =>
    renderToString(element),
): PageRenderer {
  return {
    render: (element) => render(element),
  };
}
