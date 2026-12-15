import { readFileSync } from 'node:fs';
import { HttpError } from '@angarika/core';
import type { SearchIndex, SearchResult } from './search.js';
import { searchDocs } from './search.js';

interface SearchProps {
  readonly query: string;
  readonly results: readonly SearchResult[];
  readonly total: number;
}

let cachedIndex: SearchIndex | undefined;

function loadIndex(): SearchIndex {
  try {
    cachedIndex ??= JSON.parse(
      readFileSync(new URL('../../search-index.json', import.meta.url), 'utf8'),
    ) as SearchIndex;
  } catch (error) {
    throw new HttpError(503, 'Поисковый индекс недоступен', {
      code: 'search_unavailable',
      details: error,
    });
  }

  return cachedIndex;
}

export function data(ctx: { readonly query: Record<string, string | string[]> }): SearchProps {
  const raw = ctx.query.q;
  const query = Array.isArray(raw) ? raw.join(' ') : (raw ?? '');
  return searchDocs(loadIndex(), query);
}

export default function SearchPage({ query, results, total }: SearchProps) {
  return (
    <div className="search-page">
      <h1>Поиск по документации</h1>
      <form className="search-form" action="/docs/search" method="get">
        <label className="visually-hidden" htmlFor="search-q">
          Поисковый запрос
        </label>
        <input
          id="search-q"
          name="q"
          type="search"
          defaultValue={query}
          placeholder="Например: очередь, pages:build, layout"
          maxLength={80}
        />
        <button type="submit">Найти</button>
      </form>
      {query === '' ? (
        <p>
          Введите запрос (до 8 слов). Ищутся заголовки и текст страниц; код-блоки не индексируются.
        </p>
      ) : results.length === 0 ? (
        <p>
          Ничего не найдено. Упростите запрос: поиск требует все слова; морфология не поддерживается
          («очередь» и «очереди» — разные формы).
        </p>
      ) : (
        <>
          <p className="search-count">
            {total > results.length
              ? `Показано ${String(results.length)} из ${String(total)}`
              : `Найдено: ${String(total)}`}
          </p>
          <ol className="search-results">
            {results.map((result) => (
              <li key={`${result.route}#${result.anchor}`}>
                <a href={`${result.route}${result.anchor === '' ? '' : `#${result.anchor}`}`}>
                  {result.title}
                </a>
                <p>{result.snippet}</p>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
