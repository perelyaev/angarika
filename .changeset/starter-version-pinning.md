---
'create-angarika': patch
---

Шаблон больше не подставляет версию самого `create-angarika` в зависимости
приложения: пакеты версионируются независимо, и `npm install` падал с
`notarget` на несуществующей версии (например `@angarika/node@^3.34.1`).
Версии `core`/`node`/`cli` берутся из `versions.json` пакета.
