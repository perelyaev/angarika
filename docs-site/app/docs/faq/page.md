# FAQ

## Нужен ли Node 24?

Да. Пакеты и CLI требуют Node 24+ (`engines`), потому что используют встроенный
`node:sqlite` и современные `Request`/`Response`. Более старые версии не
поддерживаются.

## Где живут зависимости UI?

В backend их нет: `react`/`react-dom` — peer-зависимости
`@angarika/render-react`, а клиентские адаптеры (`@angarika/react`,
`@angarika/vue`) ставятся в отдельный `web/` проект. `npm ls react` в каталоге
бэкенда должен быть пустым.

## Как сделать кастомную 404?

Создайте `app/404/page.tsx` и передайте её в handler:

```ts
createPageHandler({
  root: './app',
  buildDir: './.angarika/pages',
  pages,
  notFound: { route: '/404', file: 'app/404/page.tsx' },
});
```

Страница отрендерится в своей layout-цепочке с status 404. Без опции handler
отвечает текстовым 404.

## Почему нет hydration?

SSR-страницы — это HTML и ничего больше: нет клиентского бандла, гидратации,
`useEffect` и streaming. Интерактивность — отдельный клиентский слой
(`@angarika/react`/`@angarika/vue`), который живёт в `web/` и общается с API.
Для документации и контентных страниц этого достаточно, а страница остаётся
быстрой и предсказуемой.
