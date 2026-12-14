// Собирает search-index.json из markdown-страниц, перечисленных в manifest.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { renderMarkdown } from '@angarika/render-react/build-pages';
import { markdownSections } from './search-index-lib.mjs';

const root = process.cwd();
const manifestPath = join(root, '.angarika', 'pages', 'manifest.json');
const outputPath = join(root, '.angarika', 'pages', 'search-index.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

const pages = [];

for (const entry of manifest.pages) {
  if (entry.kind !== 'markdown' || entry.route === '/docs/search') continue;
  const source = readFileSync(join(root, 'app', entry.file), 'utf8');
  const markdown = renderMarkdown(source);
  const title =
    markdown.title ??
    (entry.route === '/' ? 'Angarika' : (entry.route.split('/').pop() ?? entry.route));

  pages.push({ route: entry.route, title, sections: markdownSections(markdown.html) });
}

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${JSON.stringify({ version: 1, pages }, null, 2)}\n`);
console.log(`search-index: ${String(pages.length)} pages`);
