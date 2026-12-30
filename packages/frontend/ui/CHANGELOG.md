# @angarika/ui

## 4.0.0

### Major Changes

- Angarika 4.0: минимальная версия React — 19. Peer-диапазоны
  `react`/`react-dom` подняты до `>=19 <20`; публичный API не удалён.
  Инструкция — `docs/migration-4.0.md`.

## 3.36.0

### Minor Changes

- `AlertDialog` на базе нативного `<dialog>` с `role="alertdialog"`;
  подтверждение опасных действий консоли переведено на него.

## 3.35.1

### Patch Changes

- Нейтральные формулировки copy-in UI-модели в README, CSS-комментариях и
  help-тексте `angarika add ui`.

## 3.35.0

### Minor Changes

- UI-примитивы без runtime-зависимостей: Table, Tabs,
  Checkbox, Switch, Avatar, Progress, Tooltip и Sheet. Все компоненты используют
  токены `--ui-*`, тёмную тему и доступные ARIA-роли.
