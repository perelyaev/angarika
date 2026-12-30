# @angarika/ui

React UI-кит Angarika: доступные компоненты и CSS-токены без Tailwind,
Radix и CVA. Единственная зависимость — `react` (peer).

- **Ноль runtime-зависимостей**: только `react >=18.2 <20`.
- **SSR-safe**: JS не импортирует CSS; стили подключаются отдельным файлом.
- **Токены вместо утилит**: `ui.css` задаёт `--ui-*`, тёмная тема — `.dark`
  или `[data-theme='dark']` на `<html>`.
- **Доступность**: видимый `:focus-visible`, `role="alert"`, `role="status"`,
  `aria-hidden`, `prefers-reduced-motion`.

## Установка

```bash
npm i @angarika/ui react
```

```tsx
import { Button, Card, CardContent, CardHeader, CardTitle } from '@angarika/ui';
import '@angarika/ui/ui.css';
```

## Компоненты

| Компонент                | Экспорт                                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Button                   | `Button`, `ButtonVariant`, `ButtonSize`                                                                                                                               |
| Input / Textarea / Label | `Input`, `Textarea`, `Label`                                                                                                                                          |
| Card                     | `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`                                                                                     |
| Badge                    | `Badge`, `BadgeVariant`                                                                                                                                               |
| Alert                    | `Alert`, `AlertTitle`, `AlertDescription`                                                                                                                             |
| Separator                | `Separator`                                                                                                                                                           |
| Skeleton                 | `Skeleton`                                                                                                                                                            |
| Spinner                  | `Spinner`                                                                                                                                                             |
| Table                    | `Table`, `TableHeader`, `TableBody`, `TableFooter`, `TableRow`, `TableHead`, `TableCell`, `TableCaption`                                                              |
| Tabs                     | `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent`                                                                                                                      |
| Checkbox / Switch        | `Checkbox`, `Switch`                                                                                                                                                  |
| Avatar                   | `Avatar`, `AvatarImage`, `AvatarFallback`                                                                                                                             |
| Progress                 | `Progress`                                                                                                                                                            |
| Tooltip                  | `Tooltip`, `TooltipTrigger`, `TooltipContent`                                                                                                                         |
| Sheet                    | `Sheet`, `SheetTrigger`, `SheetContent`, `SheetHeader`, `SheetTitle`, `SheetDescription`, `SheetFooter`, `SheetClose`                                                 |
| AlertDialog              | `AlertDialog`, `AlertDialogTrigger`, `AlertDialogContent`, `AlertDialogHeader`, `AlertDialogTitle`, `AlertDialogDescription`, `AlertDialogFooter`, `AlertDialogClose` |
| Dialog                   | `Dialog`, `DialogTrigger`, `DialogContent`, `DialogHeader`, `DialogTitle`, `DialogDescription`, `DialogFooter`, `DialogClose`                                         |
| DropdownMenu             | `DropdownMenu`, `DropdownMenuTrigger`, `DropdownMenuContent`, `DropdownMenuItem`, `DropdownMenuLabel`, `DropdownMenuSeparator`                                        |
| Toast                    | `ToastProvider`, `useToast`, `ToastOptions`                                                                                                                           |
| Form                     | `FormField`, `FormLabel`, `FormControl`, `FormDescription`, `FormMessage`                                                                                             |
| Утилита                  | `cn`                                                                                                                                                                  |

## Копирование в проект

Тот же набор можно скопировать командой `angarika add ui` в
`web/src/components/ui` — copy-in модель: код принадлежит проекту и
обновления не приходят сами. Подробности — `docs/ui.md`.

## SSR

Автоматические `aria-labelledby`/`aria-describedby` появляются после
монтирования: в server HTML их нет до гидратации. Dialog уважает явные
`aria-*` props, FormControl объединяет свой/дочерний `aria-describedby` с
id описания/ошибки — для no-JS/SSR задавайте их явно.

## Лицензия

MIT.
