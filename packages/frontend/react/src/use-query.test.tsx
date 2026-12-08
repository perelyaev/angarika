import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useQuery, type QueryFetcher, type UseQueryOptions } from './index.js';

afterEach(cleanup);

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve: ((value: T) => void) | undefined;
  let reject: ((error: unknown) => void) | undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return {
    promise,
    resolve: (value) => {
      resolve?.(value);
    },
    reject: (error) => {
      reject?.(error);
    },
  };
}

interface QueryViewProps {
  readonly fetcher: QueryFetcher<string>;
  readonly options?: UseQueryOptions<string>;
}

function QueryView({ fetcher, options }: QueryViewProps) {
  const query = useQuery(fetcher, options);

  return (
    <div>
      <span data-testid="loading">{String(query.isLoading)}</span>
      <span data-testid="data">{query.data ?? 'none'}</span>
      <span data-testid="error">{query.error instanceof Error ? query.error.message : 'none'}</span>
      <button type="button" onClick={query.refetch}>
        refetch
      </button>
    </div>
  );
}

describe('useQuery', () => {
  it('loading → data', async () => {
    const deferred = createDeferred<string>();
    const fetcher = vi.fn<QueryFetcher<string>>(() => deferred.promise);

    render(<QueryView fetcher={fetcher} />);

    expect(screen.getByTestId('loading').textContent).toBe('true');
    expect(screen.getByTestId('data').textContent).toBe('none');

    deferred.resolve('loaded');

    await waitFor(() => {
      expect(screen.getByTestId('data').textContent).toBe('loaded');
    });
    expect(screen.getByTestId('loading').textContent).toBe('false');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('error: сообщение и isLoading=false', async () => {
    const fetcher = vi.fn<QueryFetcher<string>>(() => Promise.reject(new Error('boom')));

    render(<QueryView fetcher={fetcher} />);

    await waitFor(() => {
      expect(screen.getByTestId('error').textContent).toBe('boom');
    });
    expect(screen.getByTestId('loading').textContent).toBe('false');
  });

  it('enabled=false: fetcher не вызывается, загрузки нет', () => {
    const fetcher = vi.fn<QueryFetcher<string>>(() => Promise.resolve('never'));

    render(<QueryView fetcher={fetcher} options={{ enabled: false }} />);

    expect(fetcher).not.toHaveBeenCalled();
    expect(screen.getByTestId('loading').textContent).toBe('false');
  });

  it('initialData доступен сразу и не показывает загрузку', () => {
    const fetcher = vi.fn<QueryFetcher<string>>(() => Promise.resolve('fresh'));

    render(<QueryView fetcher={fetcher} options={{ initialData: 'initial' }} />);

    expect(screen.getByTestId('data').textContent).toBe('initial');
    expect(screen.getByTestId('loading').textContent).toBe('false');
  });

  it('refetch абортит предыдущий запрос и игнорирует устаревший ответ', async () => {
    const requests: Deferred<string>[] = [];
    const signals: AbortSignal[] = [];
    const fetcher = vi.fn<QueryFetcher<string>>((signal) => {
      signals.push(signal);
      const deferred = createDeferred<string>();
      requests.push(deferred);
      return deferred.promise;
    });

    render(<QueryView fetcher={fetcher} />);
    expect(signals).toHaveLength(1);

    fireEvent.click(screen.getByText('refetch'));
    await waitFor(() => {
      expect(signals).toHaveLength(2);
    });

    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    requests[1]?.resolve('second');
    await waitFor(() => {
      expect(screen.getByTestId('data').textContent).toBe('second');
    });

    // Устаревший ответ пришёл позже актуального — состояние не меняется.
    requests[0]?.resolve('first');
    await Promise.resolve();
    expect(screen.getByTestId('data').textContent).toBe('second');
  });

  it('unmount абортит запрос', () => {
    const signals: AbortSignal[] = [];
    const fetcher = vi.fn<QueryFetcher<string>>((signal) => {
      signals.push(signal);
      return new Promise<string>(() => undefined);
    });

    const { unmount } = render(<QueryView fetcher={fetcher} />);
    expect(signals[0]?.aborted).toBe(false);

    unmount();

    expect(signals[0]?.aborted).toBe(true);
  });

  it('смена deps перезапускает запрос и абортит старый сигнал', async () => {
    const signals: AbortSignal[] = [];

    function DepsView({ id }: { readonly id: string }) {
      const fetcher = (signal: AbortSignal): Promise<string> => {
        signals.push(signal);
        return Promise.resolve(`id:${id}`);
      };
      const query = useQuery(fetcher, { deps: [id] });

      return <span data-testid="data">{query.data ?? 'none'}</span>;
    }

    const { rerender } = render(<DepsView id="a" />);
    await waitFor(() => {
      expect(screen.getByTestId('data').textContent).toBe('id:a');
    });

    rerender(<DepsView id="b" />);

    await waitFor(() => {
      expect(screen.getByTestId('data').textContent).toBe('id:b');
    });

    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('StrictMode-safe: двойной эффект не оставляет ошибок и абортит дубль', async () => {
    const signals: AbortSignal[] = [];
    const fetcher = vi.fn<QueryFetcher<string>>((signal) => {
      signals.push(signal);
      return Promise.resolve('strict-ok');
    });

    render(
      <StrictMode>
        <QueryView fetcher={fetcher} />
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('data').textContent).toBe('strict-ok');
    });

    expect(screen.getByTestId('error').textContent).toBe('none');
    expect(signals.length).toBeGreaterThanOrEqual(2);
    expect(signals.filter((signal) => signal.aborted).length).toBeGreaterThanOrEqual(1);
  });

  it('onSuccess и onError вызываются по результату', async () => {
    const onSuccess = vi.fn<(data: string) => void>();
    const onError = vi.fn<(error: unknown) => void>();
    const fetcher = vi.fn<QueryFetcher<string>>(() => Promise.resolve('ok'));

    render(<QueryView fetcher={fetcher} options={{ onSuccess, onError }} />);

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledWith('ok');
    });
    expect(onError).not.toHaveBeenCalled();
  });
});
