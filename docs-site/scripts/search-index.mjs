// Собирает search-index.json из markdown-страниц, перечисленных в manifest.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { renderMarkdown } from '@angarika/render-react/build-pages';

const root = process.cwd();
const manifestPath = join(root, '.angarika', 'pages', 'manifest.json');
const outputPath = join(root, '.angarika', 'pages', 'search-index.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

function plain(html) {
  return html
    .replace(/<pre[\s\S]*?<\/pre>/gu, ' ')
    .replace(/<[^>]*>/gu, ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')
    .replace(/\s+/gu, ' ')
    .trim();
}

function sections(html) {
  const clean = html.replace(/<pre[\s\S]*?<\/pre>/gu, ' ');
  const headings = [...clean.matchAll(/<h2 id="([^"]+)">([\s\S]*?)<\/h2>/gu)];
  const result = [];
  const intro = headings[0] === undefined ? clean : clean.slice(0, headings[0].index);
  const introText = plain(intro);

  if (introText !== '') result.push({ anchor: '', text: introText });

  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index];
    if (heading === undefined) continue;
    const start = (heading.index ?? 0) + heading[0].length;
    const end = headings[index + 1]?.index ?? clean.length;
    const id = heading[1] ?? '';
    const headingText = plain(heading[2] ?? '');
    const body = plain(clean.slice(start, end));
    result.push({ anchor: id, text: `${headingText} ${body}`.trim() });
  }

  return result;
}

const pages = [];

for (const entry of manifest.pages) {
  if (entry.kind !== 'markdown' || entry.route === '/docs/search') continue;
  const source = readFileSync(join(root, 'app', entry.file), 'utf8');
  const markdown = renderMarkdown(source);
  const title =
    markdown.title ??
    (entry.route === '/' ? 'Angarika' : (entry.route.split('/').pop() ?? entry.route));

  pages.push({ route: entry.route, title, sections: sections(markdown.html) });
}

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${JSON.stringify({ version: 1, pages }, null, 2)}\n`);
console.log(`search-index: ${String(pages.length)} pages`);
