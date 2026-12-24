# @angarika/blocks

Контракт композиции страниц: типизированное дерево `PageDocument`, реестр типов
блоков, Standard Schema для `props` и валидатор с лимитами. Корень пакета не
зависит от React, DOM и ядра; React-адаптер подключается отдельным подпутём
`@angarika/blocks/react`.

```bash
pnpm add @angarika/blocks
# для рендера:
pnpm add @angarika/blocks react react-dom
```

## Документ и блок

```ts
import { defineBlock, createBlockRegistry, validatePageDocument } from '@angarika/blocks';

const hero = defineBlock<{ title: string }>({
  type: 'section.hero',
  title: 'Hero',
  schema: {
    '~standard': {
      version: 1,
      vendor: 'my-app',
      validate(value) {
        const title = (value as Record<string, unknown>).title;
        return typeof title === 'string' && title.trim() !== ''
          ? { value: { title: title.trim() } }
          : { issues: [{ path: ['title'], message: 'Ожидается заголовок' }] };
      },
    },
  },
  fields: [{ name: 'title', label: 'Заголовок', kind: 'text', required: true }],
  defaultProps: { title: 'Angarika' },
});

const blocks = createBlockRegistry([hero]);

const document = {
  contractVersion: 1,
  revision: 0,
  root: {
    id: 'landing',
    type: 'page.stack',
    props: {},
    children: [{ id: 'hero', type: 'section.hero', props: { title: 'Angarika' } }],
  },
} as const;

const result = await validatePageDocument(document, blocks);
// { ok: true, value } или { ok: false, issues: [{ path, message, nodeId? }] }
```

`BlockNode`: `id`, `type`, `props`, необязательные `children` и `slots`.
`PageDocument`: `contractVersion: 1`, `revision` и `root`. Идентификаторы
уникальны во всём документе; типы берутся только из `BlockRegistry`.

`validatePageDocument(input, registry, { limits? })` проверяет:

- `contractVersion === 1`, `revision` — неотрицательное целое;
- структуру узлов, `children`/`slots`, уникальность `id`, известность `type`;
- `props` каждой схемы через Standard Schema (sync или async);
- JSON-совместимость и лимиты: по умолчанию глубина 16, 200 узлов, строка
  10 000 символов, массив 100 элементов, `props` 64 КиБ. Лимиты переопределяются
  через `limits`, например `{ maxNodes: 50 }`.

`fields` и `defaultProps` — метаданные для редактора секций (`@angarika/console`).
Тип поля `media` означает «выбери изображение из медиатеки», если панель
объявляет `mediaCommand`; схема блока всё равно проверяет `src`.
Валидация всё равно идёт через `schema`, а не через подсказки UI.

## React-адаптер

```ts
import { createReactBlockKit } from '@angarika/blocks/react';

const kit = createReactBlockKit();
kit.register(hero, function Hero({ title }) {
  return <h1>{title}</h1>;
});

await kit.validate(document);
kit.renderToStaticMarkup(document); // SSR-строка
kit.render(document); // ReactNode для вложенного рендера
```

`register(definition, component)` связывает тип с React-компонентом; `children`
и `slots` передаются компоненту как React-узлы. Неизвестный тип рендерится
безопасным fallback `<div data-block-unknown="…" role="note">`, а не белым
экраном. Компонент получает только `props`, прошедшие схему и проверенные на
JSON-совместимость.

## Острова: HTML на сервере, поведение на клиенте

Блок остаётся статическим, а маленькие интерактивные части объявляются
островами. React до клиента не доезжает: гидратор — обычная функция DOM.

```tsx
// сервер: разметка + JSON-props внутри [data-island]
const CopyCommand = defineIsland({
  name: 'quickstart-copy',
  component: ({ code, label }: { code: string; label: string }) => (
    <div>
      <button type="button" data-copy hidden>
        {label}
      </button>
      <code>{code}</code>
    </div>
  ),
});
```

```ts
// клиент: один бандл приложения, без React
import { defineIslandHydrator, hydrateIslands } from '@angarika/blocks/client';

hydrateIslands({
  hydrators: {
    'quickstart-copy': defineIslandHydrator((root, props: { code: string }) => {
      const button = root.querySelector('[data-copy]');
      button.hidden = false;
      button.addEventListener('click', () => void navigator.clipboard.writeText(props.code));
    }),
  },
});
```

Сервер проверяет props: только JSON-значения, без `undefined`, дат, функций и
циклов; по умолчанию до 8 КиБ (`maxPropsBytes`). JSON внутри `<script>` не
может закрыть элемент: `<` экранируется в `\u003c`. Клиентский рантайм
идемпотентен, изолирует ошибки (`data-island-state="error"`), поддерживает
`api.signal` и `api.onCleanup`, а при отсутствии `onError` отправляет событие
`blocks:island-error` на `document`. Без JavaScript страница остаётся читаемой:
SSR-разметка полная, а интерактивные кнопки скрыты атрибутом `hidden`.

## Границы

Документ по-прежнему описывает только данные: без выражений, произвольного
HTML/CSS/JS и загрузки кода из документа. Поведение живёт в коде приложения —
в компонентах блоков и в островах. Простой редактор секций работает в
`@angarika/console`; Vue-адаптер — следующий шаг, когда появится потребитель.
