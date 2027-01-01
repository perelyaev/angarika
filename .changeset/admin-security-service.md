---
'@angarika/admin': patch
---

Смена пароля и управление вторым фактором вынесены в `AdminSecurityService`;
TOTP-состояние пользователя обновляется через `AdminMfaStore`. `admin.ts`
сократился до фасада и общих helpers.
