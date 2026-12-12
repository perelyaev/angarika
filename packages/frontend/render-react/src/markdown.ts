import { marked } from 'marked';

/**
 * Результат сборки markdown-страницы.
 *
 * `html` — готовая HTML-строка для `dangerouslySetInnerHTML`, `title` — текст
 * первого `#` (plain text: разметка и HTML-теги сняты). Если `#` нет, `title`
 * отсутствует: подпись для `<title>` выбирает handler.
 */
export interface MarkdownPage {
  readonly html: string;
  readonly title?: string;
}

const HEADING = /<h([1-6])>([\s\S]*?)<\/h\1>/gu;
const FIRST_H1 = /<h1>([\s\S]*?)<\/h1>/u;
const HTML_TAG = /<[^>]*>/gu;
const ENTITY = /&(#x?[0-9a-f]+|[a-z]+);/giu;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * Компилирует markdown в HTML.
 *
 * Якоря заголовков ставятся на этапе сборки: `# Заголовок` →
 * `<h1 id="заголовок">`. Повторяющиеся заголовки получают суффикс `-1`, `-2`.
 * Сырой HTML проходит как есть: markdown — доверенный контент репозитория;
 * sanitizer для пользовательского контента — отдельный тикет.
 */
export function renderMarkdown(source: string): MarkdownPage {
  const rendered = marked.parse(source, { async: false, gfm: true });
  const html = addHeadingAnchors(rendered);
  const title = firstTitle(rendered);

  return title === undefined ? { html } : { html, title };
}

/** Slug в стиле GitHub: unicode-буквы/цифры, пробелы → дефисы. */
export function slugifyHeading(text: string): string {
  const slug = plainText(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/[\s_]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(/^-+|-+$/gu, '');

  return slug;
}

function addHeadingAnchors(html: string): string {
  const seen = new Map<string, number>();

  return html.replace(HEADING, (heading, level: string, inner: string) => {
    const slug = slugifyHeading(inner);
    const base = slug === '' ? 'section' : slug;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    const id = count === 0 ? base : `${base}-${String(count)}`;

    return `<h${level} id="${id}">${inner}</h${level}>`;
  });
}

function firstTitle(rendered: string): string | undefined {
  const match = FIRST_H1.exec(rendered);
  if (match?.[1] === undefined) return undefined;

  const title = plainText(match[1]);
  return title === '' ? undefined : title;
}

/** Текст без тегов и HTML-сущностей: из него считаются slug и `title`. */
function plainText(html: string): string {
  return decodeEntities(html.replace(HTML_TAG, '')).replace(/\s+/gu, ' ').trim();
}

function decodeEntities(text: string): string {
  return text.replace(ENTITY, (entity, body: string) => {
    if (!body.startsWith('#')) return NAMED_ENTITIES[body.toLowerCase()] ?? entity;

    const hexadecimal = body.startsWith('#x') || body.startsWith('#X');
    const code = Number.parseInt(body.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);

    if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return entity;

    return String.fromCodePoint(code);
  });
}
