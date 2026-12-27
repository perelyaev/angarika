# @angarika/islands

Острова (R4 из [ADR routing](../../../docs/adr-routing.md)): страница — это
статический HTML, а интерактивными становятся только явно помеченные узлы.
Полной гидратации страницы нет.

## Сервер

```ts
import { islandElement } from '@angarika/islands';

islandElement({ name: 'Counter', props: { start: 0 } });
// <div data-island="Counter" data-props="{&quot;start&quot;:0}"></div>
```

- имя и JSON-props экранируются для атрибута;
- функции, `undefined`, `Symbol` и циклические ссылки — `TypeError`, а не
  молчаливый `null`;
- `children` — доверенный HTML (обычно SSR-разметка острова).

## Клиент

```ts
import { mountIslands } from '@angarika/islands';

mountIslands({
  Counter: (props, element) => {
    /* отрисовать */
  },
});
```

- находит все `[data-island]` в `document` (или в `root`);
- монтирует по имени из реестра, передавая props и сам узел;
- повторно не монтирует уже обработанные узлы (`once: false` отключает);
- неизвестное имя, битый `data-props` и падение компонента логируются в
  `console.error` и не ломают остальные острова;
- возвращает число смонтированных островов.

## Ограничения

- реестр собирает сборщик проекта, а не пакет: компиляция `*.island.tsx` и
  бандлинг загрузчика — задача CLI/сборки приложения;
- гидратации состояния и разметки нет: остров сам решает, что отрисовать в
  своём узле.
