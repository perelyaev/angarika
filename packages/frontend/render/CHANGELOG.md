# @angarika/render

## 3.35.0

### Minor Changes

- Streaming SSR через `createPageHandler({ streaming: true })`: layout-shell
  отдаётся сразу, страница — после `data()`, fallback из ближайшего
  `loading.tsx`. Требуется React 19; ответ всегда `no-store`.
