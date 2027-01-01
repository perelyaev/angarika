# create-angarika

## 3.34.1

### Patch Changes

- ede88dc: Шаблон стартера ставит `vitest@4.1.12` вместо `3.2.4`: вся ветка vitest 3.x
  тянет `tinypool` с критическими уязвимостями (prototype pollution → RCE) и
  `@vitest/mocker` с path traversal. `npm audit` на свежем проекте теперь
  показывает 0 уязвимостей. Заодно подняты `@types/node` и `tsx`.
