# @angarika/pwa — semver-аудит публичных экспортов

Статус: аудит выполнен после 1.19.0; runtime-код очереди не меняется.
Пакет: `@angarika/pwa@1.19.0+`.

## Решение

Поддерживаемый публичный вход — только root-export `@angarika/pwa`.
`package.json` получил `exports`-карту с `.` и `./package.json`; импорт
внутренних файлов из `dist` больше не является контрактом и не
поддерживается. `main`/`types` сохранены для старых инструментов.

| Runtime-экспорт                                                           | Статус                | Комментарий                                             |
| ------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------- |
| `buildManifest`, `buildServiceWorker`                                     | public                | генераторы уровня А                                     |
| `DEFAULT_NETWORK_ONLY`                                                    | public                | опорный список для `networkOnly`                        |
| `openOfflineQueue`, `createOfflineQueue`                                  | public                | очередь уровня Б                                        |
| `createMemoryOfflineStore`, `openIndexedDbOfflineStore`                   | public                | store-адаптеры                                          |
| `DEFAULT_BLOCKED_HEADERS`, `REQUEST_ID_PATTERN`                           | public                | читаемые константы политики/валидации                   |
| `computeBackoff`, `classifyResponse`, `filterHeaders`                     | internal, removed 3.0 | внутренние helper'ы очереди; не документированы как API |
| `parseRetryAfter`, `generateRequestId`                                    | internal, removed 3.0 | внутренние helper'ы очереди                             |
| `PWA_MODULE_TEMPLATE`, `PWA_CHECK_TEMPLATE`, `PWA_OFFLINE_HTML` (`./cli`) | internal, removed 3.0 | сырые шаблоны рецепта; используйте `pwaFiles()`         |

Public-типы (`OfflineQueueOptions`, `OfflineMutationInput`,
`OfflineMutationRecord`, `ReplayResult`, `OfflineQueue`, `OfflineStore`,
`CacheRoute`, `ServiceWorkerOptions`, `PwaManifestConfig` и т.п.) остаются
частью контракта; TypeScript-интерфейсы не входят в runtime-снапшот.

## Совместимость

- Runtime-поведение и сигнатуры 1.19.0 не меняются.
- В 2.x внутренние helper'ы оставались в root-экспортах с JSDoc
  `@deprecated`; в 3.0 они удалены из публичной границы.
- Добавление нового runtime-экспорта — minor; несовместимое изменение
  существующего — major; удаление — major (после deprecation-window).
- Deep-import из `dist` не является semver-контрактом; `exports` делает это
  техническим запретом.

## Проверки

- `packages/frontend/pwa/src/public-api.test.ts`: golden-снапшот
  `Object.keys(import('./index.js')).sort()` и точная `exports`-карта.
- `docs/pwa.md` содержит границы API; README пакета ссылается на этот аудит.
- Вне объёма этого шага: `exports`-карты остальных 20+ пакетов и tarball
  pack/install smoke — отдельный этап roadmap.
