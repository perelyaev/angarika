import { RSC_HEADER } from './rsc-header.js';
import type { RscNavigationHandle, RscNavigationOptions } from './rsc-client.js';

/**
 * Node-фолбэк для `@angarika/render/rsc-client`.
 *
 * Браузерный модуль тянет `react-server-dom-webpack/client.browser`, который
 * требует webpack-рантайм. Node-импорт не должен падать на уровне модуля:
 * даём понятную ошибку при вызове. Бандлеры выбирают `browser`-условие.
 */
export function mountRscNavigation(_options: RscNavigationOptions): RscNavigationHandle {
  throw new Error('mountRscNavigation доступен только в браузерном бандле');
}

export { RSC_HEADER };
export type { RscNavigationHandle, RscNavigationOptions };
