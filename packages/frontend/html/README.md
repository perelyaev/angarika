# @angarika/html

HTML-рендерер без фреймворка (R5 из [ADR routing](../../../docs/adr-routing.md)):
`html` по умолчанию экранирует все интерполяции, доверенная разметка проходит
только через явный `raw()`. Ноль зависимостей, без DOM/React.

```ts
import { html, raw } from '@angarika/html';

const name = '<script>alert(1)</script>';
const page = html`<h1>${name}</h1>
  <footer>${raw('<b>ok</b>')}</footer>`;

page.value;
// <h1>&lt;script&gt;alert(1)&lt;/script&gt;</h1><footer><b>ok</b></footer>
```

## Правила

- строки, числа и `bigint` экранируются (`& < > " '`);
- `Html` из `html`/`raw` вставляется как есть;
- массивы склеиваются, `null`/`undefined`/`false` дают пустую строку;
- `true` → `true`;
- объекты/функции/Symbol — `TypeError`: не полагайтесь на `toString()`
  случайного объекта;
- `renderHtml(value)` приводит значение к строке, `escapeHtml(text)` —
  только экранирует.

## Назначение

SSG, письма, простые HTML-страницы и серверная разметка островов
(`trustedChildren` в `@angarika/islands`). Это не шаблонизатор с циклами и
условиями: композиция — обычный JavaScript.

## Безопасность

- интерполируйте значения только в текст или в атрибуты **в кавычках**:
  `<div data-x="${v}">`; unquoted-атрибут `<div data-x=${v}>` позволяет
  добавить новый атрибут;
- экранирование не проверяет URL-схемы: `href="${'javascript:...'}"` пройдёт;
  используйте `safeUrl(value)` (http/https/mailto + относительные пути) или
  свой allowlist; `//host/path` считается внешним http(s)-адресом, а не
  относительным путём;
- для `on*`-атрибутов и `style` используйте валидацию, а не шаблон;
- массивы должны быть ацикличными (цикл — `TypeError`).
