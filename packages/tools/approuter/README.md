# @angarika/approuter

Сканер `src/app` для Angarika: `page`, `layout` и `route` превращаются в
канонический IR с `operationId`, layout-цепочкой и диагностикой конвенции.
Код приложения не исполняется.

```ts
import { scanApp } from '@angarika/approuter';

const { routes, layouts } = await scanApp('src/app');
// routes: [{ kind: 'page', method: 'GET', path: '/users/:id',
//            file: 'users/[id]/page.tsx', layouts: ['layout.tsx'], operationId: 'get_users_id' }]
```

У путей с `*` (`[...slug]`) `operationId` не задаётся: он коллидирует с
точным роутом (`/files` и `/files/*`).

## Конвенция

| Файл                        | Результат                              |
| --------------------------- | -------------------------------------- |
| `page.tsx` / `page.ts`      | `GET` + путь каталога                  |
| `layout.tsx` / `layout.ts`  | layout-цепочка, не отдельный route     |
| `route.ts`                  | экспорты `GET/POST/...` → routes       |
| `[id]`                      | `:id`                                  |
| `[...slug]` / `[[...slug]]` | `*`; `catchAll: 'required'/'optional'` |
| `(group)`                   | группа, в URL не входит                |

## Ошибки

`scanApp` бросает `AppRouterScanError` со списком `issues`:

- `missing_default_export` — page/layout без `export default`;
- `missing_route_method` — `route.ts` без HTTP-метода;
- `page_route_conflict` / `duplicate_route`;
- `dynamic_segment_conflict` — `[id]` и `[slug]` на одном уровне;
- `catch_all_not_last`;
- `unsupported_segment` — `*` в статическом сегменте (в имени каталога);
- `unsupported_mode` — `mode` кроме `static` или нелитерал;
- `duplicate_layout` — два `layout` в каталоге;
- `app_root_not_found` — нет каталога `src/app`.

Пакет — R1 из [ADR routing](../../../docs/adr-routing.md); рантайм-интеграция
`src/app` и render split — следующие шаги.
