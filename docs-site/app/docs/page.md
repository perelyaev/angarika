# Документация Angarika

Angarika — TypeScript-бэкенд на явных контрактах: маршруты, валидация, OpenAPI,
auth, очередь, SSR-страницы и CLI. Всё работает на одном сервере без внешних
зависимостей.

## С чего начать

1. [Быстрый старт](/docs/getting-started) — установка, первый проект и первый
   маршрут.
2. [Маршруты](/docs/routing) — файловые конвенции `app/`, мутации и конфликты.
3. [Очереди](/docs/queue) — durable SQLite-очередь и воркер.
4. [React и страницы](/docs/react) — SSR, layouts и markdown.
5. [CLI](/docs/cli) — команды `angarika`.
6. [Деплой](/docs/deployment) — systemd, nginx и graceful shutdown.
7. [FAQ](/docs/faq) — короткие ответы.

## Главное

- **Один сервер.** Node, SQLite и файловая система; отдельный IP и очередь не
  требуются.
- **Явные контракты.** Типы, валидация и OpenAPI строятся из одного описания.
- **Страницы без гидратации.** `app/**/page.tsx` и `page.md` рендерятся в HTML
  на сервере; этот сайт — тому доказательство.

## Ссылки

- [GitHub](https://github.com/perelyaev/angarika)
- [npm](https://www.npmjs.com/org/angarika)
