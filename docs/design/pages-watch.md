# 1.9.2 — дизайн watch для `pages:build`

Цель: dev-цикл без ручного перезапуска. Только пересборка страниц; renderer и
dev-сервер не меняются.

## Поведение

```bash
angarika pages:build --watch
```

- первый build сразу;
- `fs.watch(root, { recursive: true })` на `app/`;
- изменения `.ts`/`.tsx` (create/change/delete) → debounce 100 мс; с 1.9.5
  фильтр включает `.md` (markdown-страницы) и пересобирает `layout.tsx`;
- сборки сериализованы: пока build идёт, изменения копятся в один rerun;
- ошибка сборки печатается в stderr, watcher продолжает жить;
- успешный build печатает `build: N pages, hash`;
- `--json` — JSON lines `{event:'build', hash, pages}` / `{event:'error'}`;
- SIGINT/SIGTERM → закрыть watcher, дождаться текущей сборки, exit 0;
- второй сигнал — exit 130 (общий контракт CLI).

## Границы

- без HMR/websocket/браузерного reload — это следующий слой;
- без инкрементальной сборки: esbuild пересобирает все страницы;
- manifest пишется как раньше; атомарная замена — отдельный тикет;
- если `fs.watch` recursive недоступен, exit 3 с подсказкой использовать
  `--watch` на поддерживаемой платформе (Node 24 Linux/macOS/Windows — ок).

## API

`watchPages(options, { signal, onBuild, onError, debounceMs })` в
`@angarika/render-react/build-pages`:

- возвращает `Promise<void>`, resolves после abort/закрытия;
- вызывает начальный `buildPages`;
- не бросает ошибки сборки наружу (только `onError`), кроме ошибок настройки.

## Тесты

- начальный build вызывается;
- изменение `.tsx` → второй build;
- несколько изменений подряд → один debounce-build;
- ошибка build → onError, watcher жив, следующее изменение снова строит;
- abort закрывает watcher, промис resolves;
- CLI `--watch` + SIGINT → exit 0 (POSIX; Windows in-process abort).
