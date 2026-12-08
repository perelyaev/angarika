import { useCallback, useEffect, useRef, useState } from 'react';
import { EMPTY_DEPS, isAbortError } from './internal.js';
import { useLatestRef } from './use-latest-ref.js';

/** Фетчер получает signal: его обязан прокинуть в fetch (клиент это умеет). */
export type QueryFetcher<TData> = (signal: AbortSignal) => Promise<TData>;

export interface UseQueryOptions<TData> {
  /** false — не запускать запрос (например, пока нет id). */
  readonly enabled?: boolean;
  /** Значения, при изменении которых запрос перезапускается (как deps useEffect). */
  readonly deps?: readonly unknown[];
  /** Начальные данные: доступны в первом рендере и при SSR. */
  readonly initialData?: TData;
  readonly onSuccess?: (data: TData) => void;
  readonly onError?: (error: unknown) => void;
}

export interface UseQueryResult<TData> {
  readonly data: TData | undefined;
  readonly error: unknown;
  readonly isLoading: boolean;
  readonly refetch: () => void;
}

/**
 * Минимальный data-fetching хук: один fetcher на запрос, отмена через
 * AbortSignal, защита от устаревших ответов.
 *
 * Контракт отмены: при размонтировании, смене deps и refetch предыдущий
 * сигнал абортится; его ответ (даже если fetch его проигнорировал) не
 * попадает в состояние. StrictMode-safe: двойной mount эффекта не оставляет
 * ошибок отмены и не перетирает актуальный результат.
 */
export function useQuery<TData>(
  fetcher: QueryFetcher<TData>,
  options: UseQueryOptions<TData> = {},
): UseQueryResult<TData> {
  const { enabled = true, deps = EMPTY_DEPS, initialData, onSuccess, onError } = options;

  const [data, setData] = useState<TData | undefined>(initialData);
  const [error, setError] = useState<unknown>(undefined);
  const [isFetching, setIsFetching] = useState(enabled);
  const [requestId, setRequestId] = useState(0);

  const fetcherRef = useLatestRef(fetcher);
  const onSuccessRef = useLatestRef(onSuccess);
  const onErrorRef = useLatestRef(onError);
  const sequence = useRef(0);

  useEffect(() => {
    if (!enabled) {
      setIsFetching(false);
      return undefined;
    }

    const controller = new AbortController();
    const current = (sequence.current += 1);
    let cancelled = false;

    setIsFetching(true);
    setError(undefined);

    void fetcherRef.current(controller.signal).then(
      (result) => {
        if (cancelled || current !== sequence.current) return;

        setData(result);
        setIsFetching(false);
        onSuccessRef.current?.(result);
      },
      (cause: unknown) => {
        if (cancelled || current !== sequence.current) return;
        if (isAbortError(cause) || controller.signal.aborted) return;

        setError(cause);
        setIsFetching(false);
        onErrorRef.current?.(cause);
      },
    );

    return () => {
      cancelled = true;
      controller.abort();
    };
    // deps — часть публичного контракта хука (как у useEffect).
  }, [enabled, requestId, ...deps]);

  const refetch = useCallback(() => {
    setRequestId((value) => value + 1);
  }, []);

  // isLoading — «данных ещё нет и запрос идёт», как у TanStack Query:
  // initialData не мигает загрузкой, а refetch с данными её не включает.
  const isLoading = isFetching && data === undefined;

  return { data, error, isLoading, refetch };
}
