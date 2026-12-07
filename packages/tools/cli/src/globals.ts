import type { OptionSpec } from './types.js';

/**
 * Глобальные флаги доступны каждой команде: парсер объединяет их с
 * декларациями команды. `--config` — единственный, кому нужно значение.
 */
export const GLOBAL_OPTIONS: readonly OptionSpec[] = [
  {
    name: 'config',
    flags: ['--config'],
    type: 'string',
    description: 'Путь к angarika.config.* (иначе ANGARIKA_CONFIG, поиск вверх от cwd)',
  },
  {
    name: 'json',
    flags: ['--json'],
    type: 'boolean',
    description: 'Машинный вывод данных в stdout',
  },
  {
    name: 'no-input',
    flags: ['--no-input'],
    type: 'boolean',
    description: 'Без интерактивных вопросов',
  },
  {
    name: 'yes',
    flags: ['--yes'],
    type: 'boolean',
    description: 'Принимать значения по умолчанию',
  },
  {
    name: 'dry-run',
    flags: ['--dry-run'],
    type: 'boolean',
    description: 'Показать план, ничего не менять',
  },
  {
    name: 'force',
    flags: ['--force'],
    type: 'boolean',
    description: 'Перезаписать существующие файлы',
  },
  {
    name: 'no-color',
    flags: ['--no-color'],
    type: 'boolean',
    description: 'Отключить ANSI-цвета (также NO_COLOR)',
  },
  {
    name: 'help',
    flags: ['--help', '-h'],
    type: 'boolean',
    description: 'Показать справку',
  },
  {
    name: 'version',
    flags: ['--version', '-v'],
    type: 'boolean',
    description: 'Показать версию',
  },
];
