# @angarika/islands

Острова (R4 из [ADR routing](../../../docs/adr-routing.md)): страница — это
статический HTML, а интерактивными становятся только явно помеченные узлы.
Полной гидратации страницы нет. Пакет не требует `lib.dom`: контейнер и
элементы описаны минимальными интерфейсами.

## Сервер

```ts
import { islandElement } from '@angarika/islands';

islandElement({ name: 'Counter', props: { start: 0 } });
// <div data-island="Counter" data-props="{&quot;start&quot;:0}"></div>
```

- имя тримится и экранируется, JSON-props экранируется для атрибута;
- `TypeError`: пустое имя, функция/`undefined`/`Symbol`, `NaN`/`Infinity`,
  Symbol-ключи, массив вместо объекта, циклические ссылки;
- `trustedChildren` — сырой HTML (доверенная SSR-разметка острова).

## Клиент

```ts
import { mountIslands } from '@angarika/islands';

const { mounted, errors } = mountIslands(
  {
    Counter: (props, element) => {
      /* отрисовать */
    },
  },
  { onError: (message) => console.warn(message) },
);
```

- находит `[data-island]` в `root` или в `document`;
- монтирует по имени из реестра (`Object.hasOwn`, прототип не участвует),
  передавая props и сам элемент;
- один и тот же узел не монтируется повторно (`once: false` отключает);
- возвращает `{ mounted, errors }`; ошибки также уходят в `onError`
  (без него — молча);
- в Node без `document` возвращает `{ mounted: 0, errors: [] }`.

## Ограничения

- реестр собирает сборщик проекта, а не пакет: компиляция `*.island.tsx` и
  бандлинг загрузчика — задача CLI/сборки приложения;
- гидратации состояния и разметки нет: остров сам решает, что отрисовать в
  своём узле.
