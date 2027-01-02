import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/.angarika/**',
      '**/.tmp-tests/**',
      '**/.stryker-tmp/**',
      'pnpm-lock.yaml',
      '**/*.config.*',
      '**/vitest.config.ts',
      // Скрипты монорепы — Node ESM вне tsconfig: type-aware линт к ним
      // неприменим, синтаксис проверяется `node --check` в docs/release.md.
      'scripts/**',
      // Сгенерированные артефакты демо: источник — генератор, не ручная правка.
      'demo/frontend/api/generated/**',
      // Playground: прекомпилированные артефакты демо.
      'site/static/playground/**',
      // Шаблон create-angarika — данные для генератора, не код монорепы
      // (зависимости резолвятся в проекте пользователя).
      'packages/tools/create-angarika-backend/template/**',
      // bin-скрипт — Node ESM вне tsconfig, как scripts/**.
      'packages/tools/create-angarika-backend/bin/**',
      // docs-site: copy-public — Node ESM вне tsconfig.
      'docs-site/scripts/**',
      // Бенчмарки документации — Node ESM вне tsconfig.
      'docs/bench/**',
      // Копируемый UI-набор генерируется из src/ при сборке — не ручная правка.
      'packages/frontend/ui/copy/**',
      // Пакетный build-скрипт — Node ESM вне tsconfig, как scripts/**.
      'packages/frontend/ui/scripts/**',
      'packages/frontend/console/scripts/**',
      'packages/frontend/render/scripts/**',
      // Интеграционный сценарий Prisma — Node ESM вне tsconfig пакета
      // (импортирует сгенерированный клиент, которого нет до prisma:generate).
      'packages/backend/postgres/test/**',
      // Пример prisma-admin импортирует сгенерированный клиент: до
      // `pnpm prisma:generate` типов нет, и type-aware линт падает на
      // unresolved типах. Типы проверяет отдельный шаг CI после генерации.
      'examples/prisma-admin/src/generated/**',
      'examples/prisma-admin/src/server.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        // projectService сам находит ближайший tsconfig по каждому файлу —
        // в монорепо с разными tsconfig у пакетов это надёжнее ручных списков.
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Логи в библиотеке — только через порт: иначе ядро начнёт писать
      // в stdout у всех потребителей, и это не отключить.
      'no-console': 'error',
      // Non-null assertion почти всегда прячет баг; пусть лучше падает typecheck.
      '@typescript-eslint/no-non-null-assertion': 'error',
      // Явные return-типы у публичных функций, но не у мелких колбэков.
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      // `_ctx` в middleware — намеренно неиспользуемый параметр.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Бенчмарки — CLI-скрипты, им console.log — это их вывод, не логи библиотеки.
    files: ['bench/**/*.ts'],
    rules: {
      'no-console': 'off',
    },
  },
  {
    // Демо, сайт и docs-site — приложения-витрины: console.log в server.ts —
    // штатный вывод.
    files: [
      'demo/**/*.ts',
      'site/**/*.ts',
      'docs-site/**/*.ts',
      'docs-site/**/*.tsx',
      'examples/**/*.ts',
    ],
    rules: {
      'no-console': 'off',
    },
  },
  prettier,
);
