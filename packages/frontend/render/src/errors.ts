/**
 * Ошибка загрузки/сборки страницы.
 *
 * Отдельный тип, а не строка: handler должен отличить «страницу забыли
 * собрать» (500 с подсказкой) от ошибки `data()` (500 без внутренностей).
 */
export class PageBuildError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PageBuildError';
  }
}
