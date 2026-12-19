/**
 * @internal
 * Нормализация для сравнения в поиске: одна функция для индекса и запроса.
 */
export function normalizeSearchText(value: string): string {
  return value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е');
}
