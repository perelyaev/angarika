import {
  computed,
  isRef,
  onScopeDispose,
  shallowRef,
  watch,
  type Ref,
  type WatchSource,
} from 'vue';
import { isAbortError } from './internal.js';

/** Фетчер получает signal: его обязан прокинуть в fetch (клиент это умеет). */
export type QueryFetcher<TData> = (signal: AbortSignal) => Promise<TData>;

export interface UseQueryOptions<TData> {
  /** false (или ref(false)) — не запускать запрос. */
  readonly enabled?: boolean | Ref<boolean>;
  /** Watch-источники: изменение перезапускает запрос. */
  readonly deps?: readonly WatchSource<unknown>[];
  /** Начальные данные: доступны в первом рендере и при SSR. */
  readonly initialData?: TData;
  readonly onSuccess?: (data: TData) => void;
  readonly onError?: (error: unknown) => void;
}

export interface UseQueryResult<TData> {
  readonly data: Ref<TData | undefined>;
  readonly error: Ref<unknown>;
  readonly isLoading: Ref<boolean>;
  readonly refetch: () => Promise<void>;
}

/**
 * Data-fetching composable: один fetcher на запрос, отмена через AbortSignal.
 *
 * При смене `deps`, `refetch` и `onScopeDispose` (unmount) предыдущий сигнал
 * абортится; устаревший ответ не попадает в refs. SSR-safe: эффекты Vue на
 * сервере не запускаются, поэтому first render отдаёт `initialData`.
 */
export function useQuery<TData>(
  fetcher: QueryFetcher<TData>,
  options: UseQueryOptions<TData> = {},
): UseQueryResult<TData> {
  const data = shallowRef<TData | undefined>(options.initialData);
  const error = shallowRef<unknown>(undefined);
  const isFetching = shallowRef(false);

  let controller: AbortController | null = null;
  let sequence = 0;
  let disposed = false;

  // Функция, а не флаг: TS иначе сужает `disposed` до литерала false
  // (присваивание живёт в другом замыкании), и условие выглядит мёртвым.
  const isDisposed = (): boolean => disposed;

  const isEnabled = (): boolean =>
    isRef(options.enabled) ? options.enabled.value : options.enabled !== false;

  const run = async (): Promise<void> => {
    if (isDisposed()) return;

    controller?.abort();
    const current = (sequence += 1);

    if (!isEnabled()) {
      isFetching.value = false;
      return;
    }

    const next = new AbortController();
    controller = next;
    isFetching.value = true;
    error.value = undefined;

    let result: TData;
    try {
      result = await fetcher(next.signal);
    } catch (cause) {
      if (isDisposed() || next.signal.aborted || current !== sequence || isAbortError(cause)) {
        return;
      }

      error.value = cause;
      isFetching.value = false;
      options.onError?.(cause);
      return;
    }

    if (isDisposed() || next.signal.aborted || current !== sequence) return;

    data.value = result;
    isFetching.value = false;
    options.onSuccess?.(result);
  };

  const sources: WatchSource<unknown>[] = [() => isEnabled()];
  for (const source of options.deps ?? []) sources.push(source);

  const stop = watch(
    sources,
    () => {
      void run();
    },
    { immediate: true },
  );

  onScopeDispose(() => {
    disposed = true;
    stop();
    controller?.abort();
  });

  const refetch = async (): Promise<void> => {
    await run();
  };

  // isLoading — «данных ещё нет и запрос идёт», как у TanStack Query:
  // initialData не мигает загрузкой, а refetch с данными её не включает.
  const isLoading = computed(() => isFetching.value && data.value === undefined);

  return { data, error, isLoading, refetch };
}
