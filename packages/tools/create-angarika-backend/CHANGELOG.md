# create-angarika

## 3.34.2

### Patch Changes

- a777811: Шаблон больше не подставляет версию самого `create-angarika` в зависимости
  приложения: пакеты версионируются независимо, и `npm install` падал с
  `notarget` на несуществующей версии (например `@angarika/node@^3.34.1`).
  Версии `core`/`node`/`cli` берутся из `versions.json` пакета.

## 3.34.1

### Patch Changes

- ede88dc: Шаблон стартера ставит `vitest@4.1.12` вместо `3.2.4`: вся ветка vitest 3.x
  тянет `tinypool` с критическими уязвимостями (prototype pollution → RCE) и
  `@vitest/mocker` с path traversal. `npm audit` на свежем проекте теперь
  показывает 0 уязвимостей. Заодно подняты `@types/node` и `tsx`.
