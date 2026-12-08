import { cleanup, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { AngarikaProvider, useAngarika, useQuery } from './index.js';

afterEach(cleanup);

describe('провайдер', () => {
  it('отдаёт клиента из контекста', () => {
    function ClientName() {
      const client = useAngarika<{ readonly name: string }>();
      return <span>{client.name}</span>;
    }

    render(
      <AngarikaProvider client={{ name: 'api' }}>
        <ClientName />
      </AngarikaProvider>,
    );

    expect(screen.getByText('api')).toBeDefined();
  });

  it('вне провайдера — внятная ошибка, а не пустой клиент', () => {
    function ClientName() {
      const client = useAngarika<{ readonly name: string }>();
      return <span>{client.name}</span>;
    }

    expect(() => render(<ClientName />)).toThrow(/AngarikaProvider/u);
  });
});

describe('SSR', () => {
  it('renderToString отдаёт initialData и клиента без useEffect', () => {
    function ServerPage() {
      const client = useAngarika<{ readonly name: string }>();
      const query = useQuery(() => Promise.resolve('fetched'), { initialData: 'initial' });

      return (
        <main>
          <span>{client.name}</span>
          <span>{query.data}</span>
          <span>{String(query.isLoading)}</span>
        </main>
      );
    }

    const html = renderToString(
      <AngarikaProvider client={{ name: 'api' }}>
        <ServerPage />
      </AngarikaProvider>,
    );

    expect(html).toContain('<span>api</span>');
    expect(html).toContain('<span>initial</span>');
    expect(html).toContain('<span>false</span>');
  });
});
