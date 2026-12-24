# Блоки страниц: `@angarika/blocks`

Нейтральный контракт композиции страниц из смысловых секций. Пакет не знает
React, DOM, Vue и ядро. React-рендерер вынесен в подпуть
`@angarika/blocks/react` (однословные имена пакетов по ADR 0009, поэтому
адаптер — подпуть, а не отдельный `blocks-react`).

## Модель

```ts
interface BlockNode {
  id: string; // стабильный уникальный идентификатор узла
  type: string; // 'section.hero', 'page.stack', ...
  props: Record<string, unknown>;
  children?: BlockNode[];
  slots?: Record<string, BlockNode[]>;
}

interface PageDocument {
  contractVersion: 1;
  revision: number;
  root: BlockNode;
}
```

`defineBlock({ type, title, description?, schema, fields?, defaultProps? })`
объявляет тип: Standard Schema для `props`, метаданные полей для редактора и
начальные props. `BlockRegistry` хранит объявленные типы; повторная регистрация
или неизвестный `type` — ошибка.

`validatePageDocument(document, registry, { limits? })` возвращает
`{ ok: true, value }` с нормализованными `props` из схем или
`{ ok: false, issues }`; проблема пути включает `path` и, если возможно,
`nodeId`. Проверяются версия контракта, `revision`, уникальность `id`,
компоненты `children`/`slots`, JSON-совместимость значений и лимиты
(`maxDepth`, `maxNodes`, `maxPropsBytes`, `maxStringLength`, `maxArrayLength`).
Схемы могут быть асинхронными, исключения наружу не выпускаются.

## React-адаптер

```ts
import { defineBlock } from '@angarika/blocks';
import { createReactBlockKit } from '@angarika/blocks/react';

const kit = createReactBlockKit();
kit.register(heroBlock, HeroSection);

const checked = await kit.validate(document);
if (checked.ok) {
  const html = kit.renderToStaticMarkup(checked.value);
  // или const tree = kit.render(checked.value) внутри React-страницы
}
```

`render` резолвит `type` в компонент, передаёт проверенные `props`, а
`children`/`slots` — как React-узлы. Неизвестный тип получает безопасный
fallback с `data-block-unknown`, страница не падает целиком. Пакет не
исполняет код из документа: `props` — только JSON-данные; компоненты
принадлежат приложению и подключаются кодом.

Тип поля `media` в `fields` — подсказка редактору: консоль показывает выбор
из медиатеки, если панель секций объявляет `mediaCommand`. Схема блока при этом
продолжает проверять `src` (например, только `/media/<id>`), поэтому выбор в UI
не ослабляет валидацию.

## Острова

Интерактивность не требует гидратации всей страницы. `defineIsland` из
`@angarika/blocks/react` рендерит компонент на сервере и кладёт рядом
JSON-props:

```html
<div data-island="quickstart-copy" data-island-state="pending">
  <script type="application/json" data-island-props="">
    { "code": "npm run dev", "label": "Скопировать" }
  </script>
  …серверная разметка…
</div>
```

`@angarika/blocks/client` — отдельный подпуть без React: `hydrateIslands({
hydrators })` находит узлы, разбирает props и вызывает гидратор
`(root, props, api)`. `api` даёт `signal` и `onCleanup`, ошибка одного острова
не ломает остальные (узел помечается `data-island-state="error"`, событие
`blocks:island-error` на `document`). Рантайм идемпотентен, без `eval` и без
записи props в `innerHTML`.

Серверная проверка props не даёт тихо потерять данные: допустимы только
JSON-значения, `undefined`/даты/функции/циклы отклоняются с `TypeError`,
размер ограничен `maxPropsBytes` (8 КиБ по умолчанию), а `<` в payload
экранируется в `\u003c`, чтобы строка не закрыла `<script>`.

Без JavaScript страница читается: SSR-разметка полная, а элементы, которые
включает гидратор, скрыты атрибутом `hidden`.

## Где используется

Лендинг `angarika.ru` по умолчанию собирает `PageDocument` на сервере из
типизированного контента и настроек: `page.stack` → `section.hero`,
`section.features`, `section.quickstart`, `section.note`, `ui.separator`,
`section.principles`. Публичная страница и предпросмотр вызывают один и тот же
React-адаптер. Первый набор блоков и метаданные полей лежат в
`docs-site/app/lib/landing-blocks.tsx`.

Редактор «Секции лендинга» в `@angarika/console` хранит черновик и ревизии
`PageDocument` в SQLite (таблицы `_angarika_blocks_*`): состав и порядок секций
меняются кнопками «Вверх»/«Вниз»/«Добавить в конец»/«Удалить», поля блоков
строятся по `fields`, публикация проверяет обязательные поля и схему. После
публикации сохранённый документ становится источником состава страницы, а
`section.hero`/`section.quickstart` продолжают получать тексты из контентного
слоя и настроек при рендере — два редактора не перетирают друг друга.

Блок «Быстрый старт» содержит остров `quickstart-copy`: кнопка копирования
команды появляется только после гидратации, сам код виден и без JavaScript.
Бандл островов (`/islands.js`) собирается esbuild отдельно и не содержит React.

## Границы этапа

Документ описывает данные: нет условий, циклов, выражений, произвольных
HTML/CSS/классов, drag-and-drop и загрузки React-кода из админки. Поведение —
в коде приложения: компоненты блоков и острова. Простой редактор состава и
порядка секций уже есть; Vue-адаптер — следующий этап по реальному сценарию.
