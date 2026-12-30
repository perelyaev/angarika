# UI-кит Angarika (copy-in, без зависимостей)

Статус: пакет `@angarika/ui` в линии 3.x; тот же набор доступен как
копируемый рецепт `angarika add ui` (copy-in модель — код принадлежит
проекту). Дополнительных зависимостей нет — только `react`.

## Зачем такой подход

Copy-in модель — «код в вашем репозитории, а не библиотека»: компонент
можно переписать, стиль — поменять токенами, поведение — расширить. Обычно
такой подход тянет CSS-фреймворк и headless-библиотеки. Здесь те же идеи
без зависимостей:

- стили — один `ui.css` с CSS-переменными (`--ui-*`) и обычными классами;
- поведение — нативные `button`/`input`/`textarea`/`label` и React;
- варианты — классы (`ui-button--outline`) через `cn()` вместо CVA;
- тёмная тема — `.dark` или `[data-theme='dark']` на `<html>`;
- никаких Radix: dialog/dropdown/toast/form — собственная логика без внешних
  зависимостей.

## Установка

Два способа. Пакет — обновления приходят вместе с версией:

```bash
npm i @angarika/ui react
```

```tsx
import { Button } from '@angarika/ui';
import '@angarika/ui/ui.css';
```

Копирование в проект — код остаётся в репозитории и меняется свободно:

`angarika add ui` берёт файлы из `@angarika/ui` (каталог `copy/` генерируется
из исходников пакета), поэтому пакет и копия не расходятся.

```bash
angarika add render      # создаёт web/ (React + Vite), если его ещё нет
angarika add ui          # копирует компоненты в web/src/components/ui
cd web && npm install
```

Повторный запуск идемпотентен: неизменённые файлы не трогаются. Если файл
изменён вручную, команда завершится с exit `1`; `--force` перезапишет набор.

## Компоненты

| Компонент                | Экспорт                                                                                                                                                               | Варианты / заметки                                                                                                 |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Button                   | `Button`                                                                                                                                                              | `variant`: primary, secondary, outline, ghost, destructive; `size`: sm, md, lg, icon; `type="button"` по умолчанию |
| Input / Textarea / Label | `Input`, `Textarea`, `Label`                                                                                                                                          | нативные атрибуты и `aria-*` передаются как есть                                                                   |
| Card                     | `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`                                                                                     | семантические секции                                                                                               |
| Badge                    | `Badge`                                                                                                                                                               | default, secondary, outline, success, warning                                                                      |
| Alert                    | `Alert`, `AlertTitle`, `AlertDescription`                                                                                                                             | `role="alert"`; info, success, warning, error                                                                      |
| Separator                | `Separator`                                                                                                                                                           | `orientation`: horizontal, vertical; `role="separator"`                                                            |
| Skeleton                 | `Skeleton`                                                                                                                                                            | шиммер, отключается при `prefers-reduced-motion`                                                                   |
| Spinner                  | `Spinner`                                                                                                                                                             | `role="status"`, `aria-label` (по умолчанию «Загрузка»)                                                            |
| Table                    | `Table`, `TableHeader`, `TableBody`, `TableFooter`, `TableRow`, `TableHead`, `TableCell`, `TableCaption`                                                              | семантическая таблица, hover-строки                                                                                |
| Tabs                     | `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent`                                                                                                                      | `role="tablist"`, ArrowLeft/ArrowRight, контролируемый `value`                                                     |
| Checkbox / Switch        | `Checkbox`, `Switch`                                                                                                                                                  | нативный checkbox / `role="switch"`, `onCheckedChange`                                                             |
| Avatar                   | `Avatar`, `AvatarImage`, `AvatarFallback`                                                                                                                             | fallback остаётся при ошибке загрузки                                                                              |
| Progress                 | `Progress`                                                                                                                                                            | `role="progressbar"`, `value`/`max`                                                                                |
| Tooltip                  | `Tooltip`, `TooltipTrigger`, `TooltipContent`                                                                                                                         | `role="tooltip"`, `aria-describedby`, hover/focus                                                                  |
| Sheet                    | `Sheet`, `SheetTrigger`, `SheetContent`, `SheetHeader`, `SheetTitle`, `SheetDescription`, `SheetFooter`, `SheetClose`                                                 | боковая панель на `<dialog>`                                                                                       |
| AlertDialog              | `AlertDialog`, `AlertDialogTrigger`, `AlertDialogContent`, `AlertDialogHeader`, `AlertDialogTitle`, `AlertDialogDescription`, `AlertDialogFooter`, `AlertDialogClose` | `role="alertdialog"` для опасных подтверждений                                                                     |
| Dialog                   | `Dialog`, `DialogTrigger`, `DialogContent`, `DialogHeader/Title/Description/Footer`, `DialogClose`                                                                    | нативный `<dialog>`: top layer, focus containment, Esc; контролируемый `open`                                      |
| DropdownMenu             | `DropdownMenu`, `DropdownMenuTrigger`, `DropdownMenuContent`, `DropdownMenuItem`, `DropdownMenuLabel`, `DropdownMenuSeparator`                                        | `role="menu"`, Arrow/Home/End/Esc, клик вне, возврат фокуса                                                        |
| Toast                    | `ToastProvider`, `useToast`                                                                                                                                           | очередь, `role="status"` (`alert` для destructive), auto-dismiss с паузой на hover/focus                           |
| Form                     | `FormField`, `FormLabel`, `FormControl`, `FormDescription`, `FormMessage`                                                                                             | связывает `id`, `aria-invalid`, `aria-describedby`; ошибка — `role="alert"`                                        |
| Утилита                  | `cn`                                                                                                                                                                  | склейка классов без зависимостей (замена `clsx`)                                                                   |

Импорт — из одного barrel-файла:

```tsx
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
} from './components/ui';
```

## Токены

`ui.css` задаёт переменные на `:root` и переопределяет их для тёмной темы.
Меняйте значения, не трогая компоненты:

```css
:root {
  --ui-radius: 0.5rem;
  --ui-primary: #0f172a;
  --ui-primary-foreground: #f8fafc;
}
```

Ключевые группы: `background/foreground`, `card`, `muted`,
`border/input`, `primary`, `secondary`, `destructive`, `success/warning/info`,
`ring`, `radius`, `font`.

## Доступность

- фокус виден через `box-shadow` из `--ui-ring` на `:focus-visible`;
- Button соблюдает `disabled`, Input/Textarea — `disabled` и `placeholder`;
- Alert имеет `role="alert"`, Spinner — `role="status"` с `aria-label`,
  Skeleton — `aria-hidden`;
- `prefers-reduced-motion` отключает шиммер и замедляет спиннер;
- контраст держится на токенах: при замене цветов проверьте пары
  `foreground/background` и `primary-foreground/primary`.

### SSR

Dialog выводит `aria-labelledby`/`aria-describedby` из DOM Title/Description
перед `showModal()` и не перетирает явные `aria-*` props. Form объединяет
`aria-describedby` ребёнка и FormControl с id описания/ошибки. Автоматические
связи появляются после монтирования, поэтому в server HTML до гидратации их
может не быть. Для no-JS/SSR-аудита задайте `aria-*` явно: Dialog принимает
их пропами, FormControl и контрол — через `aria-describedby`.

## Границы

- Компоненты не зависят от ядра и сетевого клиента: это чистый UI-слой.
- В `web/package.json` не добавляется ни одной зависимости.
- Dialog/dropdown/toast/form входят в набор, но остаются тонкими: без
  порталов, анимаций и «умных» форм-библиотек; расширяйте их в проекте.
