# Angarika UI

Компоненты скопированы из `@angarika/ui` и принадлежат проекту: их можно
свободно переписывать. Copy-in модель — код в вашем репозитории, без
runtime-зависимостей (только React).

## Файлы

- `ui.css` — токены `--ui-*` и классы компонентов;
- `index.ts` — barrel-экспорт;
- компоненты — `button`, `input`, `textarea`, `label`, `card`, `badge`,
  `alert`, `separator`, `skeleton`, `spinner`, `dialog`, `alert-dialog`,
  `dropdown`, `toast`,
  `form`, `table`, `tabs`, `checkbox`, `switch`, `avatar`, `progress`,
  `tooltip`, `sheet`;
- `cn.ts` — склейка классов.

## Использование

```tsx
import { Button, Card, CardContent } from './components/ui';
```

Тёмная тема — `.dark` или `[data-theme='dark']` на `<html>`.
Меняйте токены в `ui.css`, не трогая компоненты.
