# @angarika/cli

## 3.35.2

### Patch Changes

- Updated dependencies [a777811]
  - create-angarika@3.34.2

## 3.35.1

### Patch Changes

- Updated dependencies [ede88dc]
  - create-angarika@3.34.1

## 3.35.0

### Minor Changes

- Клиентская граница (ADR 0012, срез 1): модули с `'use client'` в прологе
  получают отдельный ESM-бандл. `buildPages` принимает `clientDir` и возвращает
  `manifest.client` со списком модулей и хешем; `angarika pages:build` пишет
  клиентский граф в `public/client` и поддерживает `--no-client`.

## 3.34.2

### Patch Changes

- Updated dependencies
  - @angarika/ui@4.0.0

## 3.34.1

### Patch Changes

- Нейтральные формулировки copy-in UI-модели в README, CSS-комментариях и
  help-тексте `angarika add ui`.
- Updated dependencies
  - @angarika/ui@3.35.1
