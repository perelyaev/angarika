import { describe, expect, it } from 'vitest';
import type { SearchIndex } from '../app/docs/search/search.js';
import { searchDocs } from '../app/docs/search/search.js';

const INDEX: SearchIndex = {
  version: 1,
  pages: [
    {
      route: '/docs/example',
      title: 'Ещё пример',
      sections: [
        { anchor: '', text: 'Вступление про очередь.' },
        { anchor: 'установка', text: 'Установка: npm i @angarika/core.' },
      ],
    },
  ],
};

describe('searchDocs', () => {
  it('ищет ё/е и показывает оригинальный snippet', () => {
    const { results } = searchDocs(INDEX, 'еще');

    expect(results).toHaveLength(1);
    expect(results[0]?.snippet).toContain('Ещё');
  });

  it('требует все слова (AND) и не делает скрытый OR', () => {
    expect(searchDocs(INDEX, 'установка npm').results).toHaveLength(1);
    expect(searchDocs(INDEX, 'установка отсутствует').results).toHaveLength(0);
  });

  it('интро без h2 получает ссылку без якоря', () => {
    const { results } = searchDocs(INDEX, 'вступление');

    expect(results[0]?.anchor).toBe('');
  });

  it('пустой запрос — без результатов', () => {
    expect(searchDocs(INDEX, '   ').results).toEqual([]);
  });
});

it('возвращает total и ограничивает показ до limit', () => {
  const pages = Array.from({ length: 25 }, (_, index) => ({
    route: `/docs/p${String(index)}`,
    title: 'x',
    sections: [{ anchor: '', text: 'x' }],
  }));
  const result = searchDocs({ version: 1, pages }, 'x');

  expect(result.total).toBe(25);
  expect(result.results).toHaveLength(20);
});
