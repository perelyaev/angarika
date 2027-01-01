---
'@angarika/admin': major
---

Публичный API `Admin` переведён на async. `listAudit`, `listSessions`,
`revokeSession`, `revokeAllSessions`, `listUsers`, `setUserRole`,
`setUserDisabled`, `mfaStatus`, `startMfaEnrollment`, `confirmMfaEnrollment`,
`pruneAudit` и `exportAudit` теперь возвращают Promise (как и ранее async
`changePassword`, `createUser`, `resetUserPassword`, `disableMfa`). Обработчики
`handleSession`, `handleManifest`, `handleSystem` и `handleLogout` тоже async.

Сервисы `AdminAuthService`, `AdminSecurityService` и `AdminCommandExecutor`
принимают зависимости, возвращающие значение или Promise (`MaybePromise`), и
`await`-ят их — это готовит runtime к async-портам и PostgreSQL. Текущие
SQLite-хранилища остаются синхронными, поэтому `createAdmin` и `Admin.close()`
по-прежнему синхронны: bootstrap владельца и стартовая очистка аудита
выполняются в конструкторе, а для будущих async-портов готовность инициализации
(`#ready`) ожидается каждым публичным методом.

Потребителям нужно `await`-ить публичные методы `Admin`; семантика, ошибки и
типы результатов не меняются.
