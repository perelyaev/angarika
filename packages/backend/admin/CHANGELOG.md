# @angarika/admin

## 3.37.0

### Minor Changes

- 7d4da83: Журнал аудита фильтруется по логину актора: `admin.listAudit({ actorUsername })`,
  фильтр `actorUsername` в ресурсе `audit` и в `audit.export`. Совпадение точное,
  строка обрезается по краям и ограничена 64 символами; консоль рисует фильтр
  автоматически по манифесту.

## 3.36.0

### Minor Changes

- c7d96f0: Журнал аудита хранит `actorUsername` — логин актора на момент записи.
  `AdminAuditEvent` получает необязательное поле `actorUsername`, ресурс `audit`
  и выгрузка JSON отдают его рядом с `actorId`; у неудачных анонимных попыток
  входа поля нет. Схема БД доезжает до v6 аддитивной миграцией: старые записи
  читаются без логина.

## 3.35.0

### Minor Changes

- `AdminContentPanelDescriptor.page` (`publish`/`list`/`rollback`):
  контракт публикации страницы целиком и валидация command id в wiring.
