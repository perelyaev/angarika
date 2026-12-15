// Чистые функции сборщика поискового индекса: без fs и manifest.
export function plainHtml(html) {
  return html
    .replace(/<pre\b[\s\S]*?<\/pre>/gu, ' ')
    .replace(/<[^>]*>/gu, ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function markdownSections(html) {
  const clean = html.replace(/<pre\b[\s\S]*?<\/pre>/gu, ' ');
  const headings = [...clean.matchAll(/<h2 id="([^"]+)">([\s\S]*?)<\/h2>/gu)];
  const result = [];
  const intro = headings[0] === undefined ? clean : clean.slice(0, headings[0].index);
  const introText = plainHtml(intro);

  if (introText !== '') result.push({ anchor: '', text: introText });

  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index];
    if (heading === undefined) continue;
    const start = (heading.index ?? 0) + heading[0].length;
    const end = headings[index + 1]?.index ?? clean.length;
    const id = heading[1] ?? '';
    const headingText = plainHtml(heading[2] ?? '');
    const body = plainHtml(clean.slice(start, end));
    result.push({ anchor: id, text: `${headingText} ${body}`.trim() });
  }

  return result;
}
