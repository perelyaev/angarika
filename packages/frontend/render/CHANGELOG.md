# @angarika/render

## 3.36.0

### Minor Changes

- Метаданные из `layout.tsx`: `metadata` layout задаёт defaults для страниц
  (root → leaf), `metadata`/`generateMetadata` страницы перекрывает их.
  Работает в SSR и SSG, включая default shell и streaming.

## 3.35.0

### Minor Changes

- Streaming SSR через `createPageHandler({ streaming: true })`: layout-shell
  отдаётся сразу, страница — после `data()`, fallback из ближайшего
  `loading.tsx`. Требуется React 19; ответ всегда `no-store`.
