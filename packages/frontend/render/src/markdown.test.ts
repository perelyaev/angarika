// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { renderMarkdown, slugifyHeading } from './markdown.js';

const FIXTURE = `# Документация

Вступление с [ссылкой](./getting-started.md) и \`inline code\`.

## Установка

\`\`\`ts
const answer = 1 < 2;
\`\`\`

- пункт один
- пункт два

| Поле | Тип    |
| ---- | ------ |
| html | string |

> Цитата

Сырой HTML: <span data-raw="1">ok</span>.
`;

describe('renderMarkdown', () => {
  it('даёт золотой HTML-снапшот (anchors, code fence, link, table)', () => {
    expect(renderMarkdown(FIXTURE).html).toMatchSnapshot();
  });

  it('берёт title из первого # как plain text', () => {
    expect(renderMarkdown(FIXTURE).title).toBe('Документация');
    expect(renderMarkdown('# Hello *world*').title).toBe('Hello world');
    expect(renderMarkdown('# `code` и [ссылка](/x)').title).toBe('code и ссылка');
  });

  it('не выдумывает title без #', () => {
    expect(renderMarkdown('## Только второй уровень').title).toBeUndefined();
  });

  it('ставит slugify-id на заголовки', () => {
    const { html } = renderMarkdown(FIXTURE);

    expect(html).toContain('<h1 id="документация">Документация</h1>');
    expect(html).toContain('<h2 id="установка">Установка</h2>');
  });

  it('различает повторяющиеся заголовки суффиксом', () => {
    const { html } = renderMarkdown('# A\n\n# A\n\n## A');

    expect(html).toContain('<h1 id="a">A</h1>');
    expect(html).toContain('<h1 id="a-1">A</h1>');
    expect(html).toContain('<h2 id="a-2">A</h2>');
  });

  it('оставляет code fence и ссылки рабочими, экранируя код', () => {
    const { html } = renderMarkdown(FIXTURE);

    expect(html).toContain('<pre><code class="hljs language-ts">');
    expect(html).toContain('<a href="./getting-started.md">ссылкой</a>');
    expect(html).toContain('<p>Сырой HTML: <span data-raw="1">ok</span>.</p>');
  });

  it('slugify убирает пунктуацию и сохраняет unicode', () => {
    expect(slugifyHeading('Привет, мир!')).toBe('привет-мир');
    expect(slugifyHeading('  API / v1  ')).toBe('api-v1');
    expect(slugifyHeading('Установка (Windows)')).toBe('установка-windows');
  });
});

it('не берёт title из fenced/indented code', () => {
  const fenced = '```bash\n# Install via CLI\nnpm i x\n```\n\n# Real title\n';
  expect(renderMarkdown(fenced).title).toBe('Real title');

  const tilde = '~~~\n# Not a title\n~~~\n\n# Tilde page\n';
  expect(renderMarkdown(tilde).title).toBe('Tilde page');

  const indented = '    # comment in code\n\n# Indented page\n';
  expect(renderMarkdown(indented).title).toBe('Indented page');
});

it('не размыкает внешний fence по внутреннему с info-строкой', () => {
  const nested =
    '````md\n```bash\n# Это комментарий в примере кода\n```\n````\n\n# Настоящий заголовок страницы\n';
  expect(renderMarkdown(nested).title).toBe('Настоящий заголовок страницы');
});

describe('подсветка кода', () => {
  it('подсвечивает bash/ts/diff и сохраняет language-*', () => {
    const { html } = renderMarkdown(
      '```bash\nnpm i @angarika/core\n```\n\n```ts\nconst x = 1;\n```\n\n```diff\n- old\n+ new\n```',
    );

    expect(html).toContain('class="hljs language-bash"');
    expect(html).toContain('class="hljs language-ts"');
    expect(html).toContain('class="hljs language-diff"');
    expect(html).toMatch(/hljs-[a-z]+/u);
  });

  it('не экранирует код повторно (< и &&)', () => {
    const { html } = renderMarkdown('```ts\nconst x = 1 < 2 && a > b;\n```');

    expect(html).toContain('&lt;');
    expect(html).toContain('&amp;&amp;');
    expect(html).not.toContain('&amp;lt;');
  });

  it('неизвестный язык — plain fallback с экранированием', () => {
    const { html } = renderMarkdown('```unknown\n<script>alert(1)</script>\n```');

    expect(html).toContain('<pre><code class="language-unknown">');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('class="hljs');
  });

  it('html-фенс с <html> остаётся экранированным', () => {
    const { html } = renderMarkdown('```html\n<html><body>x</body></html>\n```');

    expect(html).toContain('&lt;');
    expect(html).not.toContain('<html>');
  });

  it('title из fenced # не берётся при подсветке', () => {
    const { title } = renderMarkdown('```bash\n# comment\n```\n\n# Real');
    expect(title).toBe('Real');
  });
});

it('подсвечивает tsx (алиас typescript), ini и nginx', () => {
  const { html } = renderMarkdown(
    '```tsx\nconst el = <div>{x}</div>;\n```\n\n' +
      '```ini\n[server]\nport = 3002\n```\n\n' +
      '```nginx\nlocation / { proxy_pass http://127.0.0.1:3002; }\n```',
  );

  expect(html).toContain('class="hljs language-tsx"');
  expect(html).toContain('class="hljs language-ini"');
  expect(html).toContain('class="hljs language-nginx"');
  expect(html).toMatch(/hljs-[a-z]+/u);
});
