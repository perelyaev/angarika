# 1.9.5 — layouts + markdown в сборке страниц

Статус: реализовано в 1.9.5 (`@angarika/render-react`). Рабочий контракт и
эксплуатация — в [`docs/page-render.md`](../page-render.md).

Цель: docs-site MVP без отдельного SSG. Страницы остаются в `app/`, общий
layout даёт навигацию, markdown — контент. Дизайн до кода.

## Layouts

```
app/layout.tsx                 # корневой (опционально)
app/docs/layout.tsx            # вложенный (опционально)
app/docs/getting-started/page.tsx
```

- `layout.tsx` экспортирует `default` — React-компонент с `{ children }`;
- layout применяется ко всем страницам своего каталога и вложенных;
- порядок: корневой → … → ближайший к странице;
- у layout нет `data`/`validate` в MVP: только разметка и статические props;
- `page.tsx` рендерится внутрь цепочки через `createElement`;
- build компилирует `layout.tsx` в зеркальный `layout.js` рядом с `page.js`.

Ограничения MVP: без `loading.tsx`/`error.tsx`/template, без layout-параметров,
без отдельных layout-данных.

## Markdown-страницы

```
app/docs/getting-started/page.md
```

- `page.md` — полноценная страница наравне с `page.tsx`;
- build читает markdown и генерирует `page.js`, экспортирующий `{ html, title? }`;
- handler рендерит `html` через `dangerouslySetInnerHTML` **внутрь layout**;
- markdown считается доверенным (контент репозитория); sanitizer — отдельный
  тикет для пользовательского контента;
- поддержка: заголовки, списки, code fence, ссылки, изображения, таблицы;
- без MDX, без frontmatter-схемы; `title` — первый `#` или имя файла;
- подсветка кода — P2, в MVP `<pre><code>`.

## Сборка

- `buildPages` компилирует `.tsx` через esbuild и `.md` через markdown-парсер;
- в manifest добавляются `kind: 'page'|'layout'|'markdown'` и `file`;
- зеркальная структура сохраняется: `app/docs/page.md` → `docs/page.js`;
- `page.md` и `page.tsx` в одном каталоге — конфликт сборки, не «последний
  победил»;
- route-scan должен видеть `page.md` для conflict-детекта; в OpenAPI страницы
  по-прежнему не входят.

## API / handler

- `createPageHandler` находит page/layout-модули в buildDir по route;
- markdown-модуль: `{ html, title? }`, рендерится в layout;
- отсутствие layout не ошибка; отсутствие page — 404;
- ошибка сборки layout/markdown — 500 с подсказкой пересобрать.

## Тесты

- root layout + nested layout, порядок обёртки;
- layout без page → 404; page без layout — работает;
- markdown → HTML, заголовок, code fence, ссылка;
- `page.md` + `page.tsx` конфликт → ошибка сборки;
- markdown внутри layout (nav присутствует);
- manifest kinds и hash;
- watch пересобирает `.md` и layout.

## Открытые решения для ревью

1. Markdown-парсер: `marked` (лёгкий, ESM) или `markdown-it`? Зависимость
   только в build-части, runtime получает готовый HTML.
2. `title` из первого `#` или frontmatter? Предлагаю первое, frontmatter — P2.
3. Нужен ли `layout.tsx` с `data` в MVP, или только статическая разметка?
4. Вложенные layouts — да, или только корневой для docs MVP?
5. `page.md` как отдельный файл или `content/*.md` + `page.tsx`-обёртка?

## Решения после design-review

- **Оболочка документа — корневой layout.** `app/layout.tsx` рендерит
  `<!doctype html><html><head><body>`; page-компоненты рендерят только фрагмент.
  Если корневого layout нет, handler оборачивает вывод в минимальный default
  shell с `<title>` из markdown/имени страницы. При наличии layout вывод
  проверяется на повторный `<html>`: ошибка с понятным сообщением.
- **title** — первый `#`; заголовок остаётся в body, копия идёт в `<title>`
  с экранированием. Frontmatter — P2.
- **Парсер** — `marked` в build-части, runtime получает готовую HTML-строку.
  Golden-снапшот выхлопа. Raw HTML проходит: markdown доверенный, это граница
  будущего sanitizer-тикета.
- **Layout props**: `{ children, pathname }`; `pathname` — read-only инъекция
  для активной навигации, без layout-`data`.
- **Вложенные layouts** — цепочкой; debug-лог глубины/источников.
- **`page.md`** — файл страницы; `content/*.md` + обёртка не вводим.
- **Якоря заголовков** — slugify + `id` на этапе build, в MVP.
- **watch** фильтрует `.md` и `layout.tsx`; пересборка markdown/layout.
- Manifest: `kind: 'page'|'layout'|'markdown'`; markdown-модуль экспортирует
  `{ html: string, title?: string }`, не JSX.
- Конфликт `page.md` + `page.tsx` — ошибка с обоими путями.
- Ошибка layout — тот же missing-build механизм, не новый.

## Реализация 1.9.5

- **Парсер**: `marked` 18 — обычная `dependencies` пакета, но импортируется
  только из `build-pages`; основной вход `dist/index.js` его не грузит.
- **Markdown-модуль**: ESM с `const html`/`const title` и named-экспортами
  `export { html }` (`title` — если есть `#`); JSX/React в модуле нет.
- **Якоря**: slugify на этапе build — unicode-буквы/цифры, пробелы в `-`,
  пунктуация вырезается; повтор заголовка получает `-1`, `-2`.
- **Manifest**: к записи добавлены `kind` (`page`/`layout`/`markdown`/`module`)
  и `file` (исходник относительно `app/`); `module` — обычный `.ts`/`.tsx`
  вроде компонентов, который компилируется вместе со страницами.
- **Конфликт**: проверяется до `rm(buildDir)`, чтобы старая сборка осталась
  рабочей; `route-scan` тоже видит `page.md` и падает с обоими файлами.
- **Doctype**: React не рендерит `<!doctype>`, поэтому при наличии корневого
  layout handler добавляет `<!doctype html>` к выводу, начинающемуся с
  `<html>`; вложенный `<html>` — 500 с actionable-сообщением.
- **Title**: default shell (без корневого layout) берёт plain text первого `#`
  или имя страницы из pathname и экранирует его; при корневом layout `<title>`
  остаётся ответственностью layout — layout получает только
  `{ children, pathname }`.
- **Debug**: опция `debug(info)` — `{ pathname, page, markdown, title?, layouts }`,
  `layouts` в порядке root → leaf относительно buildDir; ошибки debug-колбэка
  не ломают рендер.
- **Watch**: фильтр `.md` добавлен и в `fs.watch`, и в polling-fallback;
  изменение `layout.tsx` пересобирает страницы как раньше.
