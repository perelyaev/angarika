import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import http from 'highlight.js/lib/languages/http';
import ini from 'highlight.js/lib/languages/ini';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import nginx from 'highlight.js/lib/languages/nginx';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { marked, Renderer } from 'marked';

hljs.registerLanguage('bash', bash);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('http', http);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('css', css);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('diff', diff);
hljs.registerLanguage('ini', ini);
hljs.registerLanguage('nginx', nginx);

const CODE_LANGUAGE = /^[a-z0-9+#.-]+$/iu;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderCode(token: { text: string; lang?: string }): string {
  const language = token.lang?.trim().split(/\s+/u)[0] ?? '';
  const safeLanguage = CODE_LANGUAGE.test(language) ? language : '';
  const registered = safeLanguage !== '' && hljs.getLanguage(safeLanguage) !== undefined;

  if (!registered) {
    const className = safeLanguage === '' ? '' : ` class="language-${safeLanguage}"`;
    return `<pre><code${className}>${escapeHtml(token.text)}</code></pre>\n`;
  }

  // hljs.highlight() возвращает уже экранированный HTML: повторно не экранируем.
  const highlighted = hljs.highlight(token.text, {
    language: safeLanguage,
    ignoreIllegals: true,
  });

  return (
    `<pre><code class="hljs language-${safeLanguage}">` + `${highlighted.value}</code></pre>\n`
  );
}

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
  const renderer = new Renderer();
  renderer.code = (token) => renderCode(token);
  const rendered = marked.parse(source, { async: false, gfm: true, renderer });
  const html = addHeadingAnchors(rendered);
  const title = firstTitle(source);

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

function firstTitle(source: string): string | undefined {
  const match = /^ {0,3}#[ \t]+(.+)$/mu.exec(maskCodeBlocks(source));
  if (match?.[1] === undefined) return undefined;

  const inline = marked.parseInline(match[1], { async: false });
  const title = plainText(inline);
  return title === '' ? undefined : title;
}

/**
 * Заменяет fenced/indented code пустыми строками, сохраняя переводы строк.
 * `#` внутри примера кода не должен становиться title страницы.
 */
function maskCodeBlocks(source: string): string {
  const lines = source.split('\n');
  let fence: string | undefined;

  return lines
    .map((line) => {
      if (fence !== undefined) {
        const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line);
        const marker = closing?.[1];
        if ((marker?.length ?? 0) >= fence.length && marker?.startsWith(fence.charAt(0)) === true) {
          fence = undefined;
        }
        return '';
      }

      const opening = /^ {0,3}(`{3,}|~{3,})/u.exec(line);
      const marker = opening?.[1];
      if (marker !== undefined) {
        fence = marker.charAt(0).repeat(marker.length);
        return '';
      }

      if (/^(?: {4}|\t)/u.test(line)) return '';
      return line;
    })
    .join('\n');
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
