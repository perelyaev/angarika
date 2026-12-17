# @angarika/pwa

Уровень А: webmanifest и service worker для контентных страниц без hydration.

```ts
const manifest = buildManifest({
  name: 'Angarika',
  icons: [{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
});

const sw = buildServiceWorker({
  version: '1',
  routes: [{ prefix: '/docs', mode: 'force-cache' }],
  networkOnly: ['/api', '/auth', '/payments/webhook'],
});
```

- `force-cache` → stale-while-revalidate;
- `no-store` → network-only, офлайн → offline-страница;
- `/api`, auth, вебхуки и мутации — network-only без исключений.

SW и манифест — шаблоны сборки, не импорт в ядро. Офлайн-очередь мутаций —
уровень Б, отдельный релиз.
