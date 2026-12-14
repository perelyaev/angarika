# 1.9.11 — подсветка кода в markdown

Цель: code fence в docs-site перестают быть монохромными. Подсветка —
**только на этапе сборки**, runtime-handler и клиент не меняются.

## Решение

- `highlight.js` (sync, ESM) в build-части `@angarika/render-react`;
- `renderMarkdown` остаётся синхронной: `marked` рендерит fence через
  собственный renderer, `highlight.js` возвращает HTML со span-классами;
- в HTML: `<pre><code class="hljs language-bash">…` — существующий
  контракт `language-*` сохраняется, добавляется `hljs`;
- неизвестный язык → обычный экранированный `<pre><code class="language-x">`
  без подсветки; `highlightAuto` не используем;
- inline code (`\`…\``) не подсвечивается;
- заголовок/title из fence по-прежнему не берётся (маскирование 1.9.7
  не меняется);
- CSS-тема — ответственность потребителя. В docs-site `public/style.css`
  добавляются `.hljs-*` токены; пакет тему не навязывает;
- runtime не импортирует `highlight.js`: модуль берётся только из
  `build-pages`/markdown-build.

## Языки

Регистрируем только нужные (`highlight.js/lib/core` + регистрация):

- bash/shell, typescript, javascript, json, http, sql, xml/html, css, yaml,
  dockerfile.

Неизвестный/незарегистрированный язык — fallback без подсветки, не ошибка
сборки.

## Безопасность

- код экранируется до/внутри highlight.js; raw HTML в fence остаётся
  текстом;
- `<script>` в fence не исполняется и не ломает разметку;
- title/slugify работают по исходнику, не по подсвеченному HTML.

## Изменения

- `markdown.ts`: renderer code + `highlight.js`;
- `package.json`: зависимость `highlight.js` (build-часть);
- golden-снапшот обновляется и пиннингует span-классы;
- docs-site: `.hljs-*` стили, примеры CLI/очереди;
- `docs/page-render.md`: контракт классов и fallback.

## Тесты

- bash/ts/json fence → `hljs` + ожидаемые токены;
- неизвестный язык → plain fallback без `hljs`;
- `<script>` в fence экранирован;
- inline code не меняется;
- title не берётся из fenced `#`;
- golden snapshot.

## Не входит

- клиентский JS, copy-button, line numbers, theme switcher;
- Mermaid/диаграммы;
- подсветка в `page.tsx` JSX.

## Открытые решения

1. `highlight.js` или Shiki? Предлагаю highlight.js: синхронный, без
   асинхронного singleton, меньше влияет на build API.
2. Набор языков выше — достаточен для 7 docs-страниц?
3. Тема в docs-site — одна (тёмная) или light/dark CSS-переменные?
4. Fallback неизвестного языка — plain код (предлагаю) или `highlightAuto`?
5. Подсвечивать ли inline code? Предлагаю нет.

Статус: реализовано в 1.9.11; highlight.js 11.12.0 закреплён точно.
