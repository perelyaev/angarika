# Ревью: create-angarika

- **Версия:** 1.5.0
- **Каталог:** `packages/tools/create-angarika-backend`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

createProject: backend-шаблон, npm create angarika; paths/package manager/установка.

## 2. Публичный API

- `createProject`
- `ScaffoldOptions`

## 3. Зависимости и границы

- Runtime: нет runtime-зависимостей
- Package dependencies: нет
- Peer: нет

## 4. Что смотреть в коде

- Path traversal/имя проекта
- Существующая директория/--force
- Шаблон без react/vue
- Offline/install behaviour
- Windows пути

## 5. Риски и известные ограничения

- Секреты в шаблоне
- Перезапись файлов
- Рассинхронизация шаблона с CLI

## 6. Файлы в ревью

Исходники (0):


Тесты (1):

- `test/create.test.ts`

## 7. Как проверить

```bash
pnpm --filter create-angarika build
pnpm --filter create-angarika typecheck
pnpm --filter create-angarika test
```

## 8. Чек-лист ревьюера

- [ ] Публичный API соответствует README и semver 1.x
- [ ] Нет `node:*` там, где пакет должен быть runtime-neutral
- [ ] Ошибки и границы (пустые входы, лимиты, таймауты) покрыты тестами
- [ ] Нет секретов/сырых путей в логах и метриках
- [ ] Документация и примеры не расходятся с кодом
- [ ] Нет скрытых breaking-изменений относительно 1.5.0

## 9. Вердикт

`pending` — заполняется ревьюером: approve / changes requested / block, с ссылками на строки.
