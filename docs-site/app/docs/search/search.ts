import { normalizeSearchText } from '@angarika/render-react';

export interface SearchSection {
  readonly anchor: string;
  readonly text: string;
}
export interface SearchPageEntry {
  readonly route: string;
  readonly title: string;
  readonly sections: readonly SearchSection[];
}
export interface SearchIndex {
  readonly version: number;
  readonly pages: readonly SearchPageEntry[];
}
export interface SearchResult {
  readonly route: string;
  readonly title: string;
  readonly anchor: string;
  readonly snippet: string;
  readonly score: number;
}

function tokens(query: string): readonly string[] {
  return normalizeSearchText(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token !== '')
    .slice(0, 8);
}

function normalizedWithMap(original: string): {
  readonly normalized: string;
  readonly map: readonly number[];
} {
  let normalized = '';
  const map: number[] = [];

  for (let index = 0; index < original.length; index += 1) {
    const piece = normalizeSearchText(original[index] ?? '');
    normalized += piece;
    for (let offset = 0; offset < piece.length; offset += 1) map.push(index);
  }

  return { normalized, map };
}

function snippet(original: string, terms: readonly string[], length = 160): string {
  const { normalized, map } = normalizedWithMap(original);
  let first = -1;

  for (const term of terms) {
    const found = normalized.indexOf(term);
    if (found !== -1 && (first === -1 || found < first)) first = found;
  }

  if (first === -1) return original.length <= length ? original : `${original.slice(0, length)}…`;

  const originalFirst = map[first] ?? 0;
  const start = Math.max(0, originalFirst - 60);
  const end = Math.min(original.length, start + length);
  return `${start > 0 ? '…' : ''}${original.slice(start, end)}${end < original.length ? '…' : ''}`;
}

export function searchDocs(
  index: SearchIndex,
  rawQuery: string,
  limit = 20,
): { readonly query: string; readonly results: readonly SearchResult[]; readonly total: number } {
  const query = rawQuery.trim().slice(0, 80);
  const terms = tokens(query);
  if (terms.length === 0) return { query, results: [], total: 0 };

  const results: SearchResult[] = [];

  for (const page of index.pages) {
    const title = normalizeSearchText(page.title);
    const sectionTexts = page.sections.map((section) => ({
      section,
      text: normalizeSearchText(section.text),
      anchor: normalizeSearchText(section.anchor),
    }));
    const haystack = [title, ...sectionTexts.map((entry) => entry.text)].join(' ');

    if (!terms.every((term) => haystack.includes(term))) continue;

    let score = 0;
    for (const term of terms) {
      if (title.includes(term)) score += 10;
    }

    let best = 0;
    let bestScore = -1;
    for (let position = 0; position < sectionTexts.length; position += 1) {
      const entry = sectionTexts[position];
      if (entry === undefined) continue;
      let sectionScore = 0;

      for (const term of terms) {
        if (entry.text.includes(term)) sectionScore += 1;
        if (entry.anchor.length > 0 && entry.anchor.includes(term)) sectionScore += 5;
      }

      score += sectionScore;
      if (sectionScore > bestScore) {
        bestScore = sectionScore;
        best = position;
      }
    }

    const chosen = page.sections[best];
    if (chosen === undefined) continue;

    results.push({
      route: page.route,
      title: page.title,
      anchor: chosen.anchor,
      snippet:
        bestScore === 0 && terms.some((term) => title.includes(term))
          ? snippet(page.title, terms)
          : snippet(chosen.text, terms),
      score,
    });
  }

  results.sort((left, right) => right.score - left.score || left.route.localeCompare(right.route));
  return { query, results: results.slice(0, limit), total: results.length };
}
