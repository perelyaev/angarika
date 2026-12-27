const REPLACEMENTS: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Экранирование содержимого атрибута: кавычки, `<`, `>`, `&`. */
export function escapeAttribute(value: string): string {
  return value.replace(/[&<>"']/gu, (char) => REPLACEMENTS[char] ?? char);
}
