# PWA

`@angarika/pwa` — уровень А: webmanifest и service worker. Сайт без SW
остаётся обычным сайтом; офлайн-очередь мутаций — отдельный уровень Б.

```ts
buildManifest({ name, icons: [{ src: '/icon-512.png', sizes: '512x512' }] });
buildServiceWorker({
  version: '1',
  routes: [{ prefix: '/docs', mode: 'force-cache' }],
});
```

Маппинг:

- `force-cache` → stale-while-revalidate;
- `no-store` → network-only; офлайн → `/offline`;
- `/api`, auth, вебхуки, мутации → network-only.

Кэшируется готовый HTML по URL, не данные для hydration. `x-request-id` в
офлайн-очередь мутаций попадёт на уровне Б.

`SHELL` должен ссылаться на реально существующие ответы: `install` падает
целиком, если хотя бы один URL отдаёт 404. Офлайн-страница прекашируется
автоматически вместе с shell.
