/**
 * Публичный API @angarika/islands (R4).
 *
 * Серверная часть — `islandElement` для разметки `data-island`; клиентская —
 * `mountIslands`, монтирующий компоненты из реестра. Полной гидратации
 * страницы нет: остров сам решает, что отрисовать внутри своего узла.
 *
 * Пакет не требует DOM-типов: контейнер и элементы описаны минимальными
 * интерфейсами и подходят как настоящему DOM, так и тестовым фейкам.
 */
export { islandElement, type IslandElementOptions } from './element.js';
export {
  escapeAttribute,
  ISLAND_ATTRIBUTE,
  ISLAND_PROPS_ATTRIBUTE,
  mountIslands,
  type IslandComponent,
  type IslandContainerLike,
  type IslandElementLike,
  type IslandMountResult,
  type IslandProps,
  type IslandRegistry,
  type MountIslandsOptions,
} from './mount.js';
