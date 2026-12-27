/**
 * Публичный API @angarika/islands (R4).
 *
 * Серверная часть — `islandElement` для разметки `data-island`; клиентская —
 * `mountIslands`, монтирующий компоненты из реестра. Полной гидратации
 * страницы нет: остров сам решает, что отрисовать внутри своего узла.
 */
export { islandElement, type IslandElementOptions } from './element.js';
export { escapeAttribute } from './escape.js';
export {
  ISLAND_ATTRIBUTE,
  ISLAND_PROPS_ATTRIBUTE,
  mountIslands,
  type IslandComponent,
  type IslandProps,
  type IslandRegistry,
  type MountIslandsOptions,
} from './mount.js';
