// Собирает search-index.json из markdown-страниц, перечисленных в manifest.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderMarkdown } from '@angarika/render-react/build-pages';
import { markdownSections } from './search-index-lib.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifestPath = join(root, '.angarika', 'pages', 'manifest.json');
const outputPath = join(root, '.angarika', 'pages', 'search-index.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

const pages = [];

for (const entry of manifest.pages) {
  if (entry.kind !== 'markdown' || entry.route === '/docs/search' || entry.route === '/offline') {
    continue;
  }
  if (typeof entry.route !== 'string') {
    throw new Error(`search-index: markdown ${entry.file} без route`);
  }
  const source = readFileSync(join(root, 'app', entry.file), 'utf8');
  const markdown = renderMarkdown(source);
  const title =
    markdown.title ??
    (entry.route === '/' ? 'Angarika' : (entry.route.split('/').pop() ?? entry.route));

  pages.push({ route: entry.route, title, sections: markdownSections(markdown.html) });
}

mkdirSync(dirname(outputPath), { recursive: true });
const temporary = `${outputPath}.tmp`;
writeFileSync(temporary, `${JSON.stringify({ version: 1, pages }, null, 2)}\n`);
renameSync(temporary, outputPath);
console.log(`search-index: ${String(pages.length)} pages`);
