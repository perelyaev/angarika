import { createHash } from 'node:crypto';

/**
 * Переводы строк нормализуются перед хешированием: Windows-checkout с CRLF и
 * POSIX с LF должны давать один checksum, иначе CI и разработчик видят
 * ложный «файл изменился».
 */
export function normalizeSql(sql: string): string {
  return sql.replace(/\r\n?/gu, '\n');
}

/**
 * SHA-256 содержимого SQL в hex. Считается по `up`-части миграции (down не
 * входит: добавить down к уже применённой миграции — законная эволюция).
 */
export function checksumOf(sql: string): string {
  return createHash('sha256').update(normalizeSql(sql), 'utf8').digest('hex');
}
