import { onScopeDispose, shallowRef, type Ref } from 'vue';
import { isAbortError } from './internal.js';

/** Мутатор получает signal: отмена при scope dispose и при повторном mutate. */
export type MutationMutator<TData, TVars> = (vars: TVars, signal: AbortSignal) => Promise<TData>;

export interface UseMutationResult<TData, TVars> {
  /**
   * Запускает мутацию. Возвращает результат или undefined при ошибке/отмене:
   * ошибка уже лежит в `error`, отвергнутый промис здесь не нужен.
   */
  readonly mutate: (vars: TVars) => Promise<TData | undefined>;
  readonly data: Ref<TData | undefined>;
  readonly error: Ref<unknown>;
  readonly isPending: Ref<boolean>;
  /** Сбрасывает data/error/pending и абортит текущий запрос. */
  readonly reset: () => void;
}

/**
 * Мутация: один активный запрос за раз. Новый `mutate` абортит предыдущий,
 * уничтожение scope компонента тоже абортит — поздний ответ не пишет в refs.
 */
export function useMutation<TData, TVars>(
  mutator: MutationMutator<TData, TVars>,
): UseMutationResult<TData, TVars> {
  const data = shallowRef<TData | undefined>(undefined);
  const error = shallowRef<unknown>(undefined);
  const isPending = shallowRef(false);

  let controller: AbortController | null = null;
  let sequence = 0;
  let disposed = false;

  // Функция, а не флаг: TS иначе сужает `disposed` до литерала false
  // (присваивание живёт в другом замыкании), и условие выглядит мёртвым.
  const isDisposed = (): boolean => disposed;

  onScopeDispose(() => {
    disposed = true;
    controller?.abort();
  });

  const mutate = async (vars: TVars): Promise<TData | undefined> => {
    if (isDisposed()) return undefined;

    controller?.abort();
    const next = new AbortController();
    controller = next;
    const current = (sequence += 1);

    isPending.value = true;
    error.value = undefined;

    try {
      const result = await mutator(vars, next.signal);
      if (isDisposed() || next.signal.aborted || current !== sequence) return undefined;

      data.value = result;
      isPending.value = false;
      return result;
    } catch (cause) {
      if (isDisposed() || next.signal.aborted || current !== sequence || isAbortError(cause)) {
        return undefined;
      }

      error.value = cause;
      isPending.value = false;
      return undefined;
    }
  };

  const reset = (): void => {
    controller?.abort();
    sequence += 1;
    isPending.value = false;
    data.value = undefined;
    error.value = undefined;
  };

  return { mutate, data, error, isPending, reset };
}
