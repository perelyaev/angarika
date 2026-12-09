import { useCallback, useEffect, useRef, useState } from 'react';
import { isAbortError } from './internal.js';
import { useLatestRef } from './use-latest-ref.js';

/** Мутатор получает signal: отмена при unmount и при повторном mutate. */
export type MutationMutator<TData, TVars> = (vars: TVars, signal: AbortSignal) => Promise<TData>;

export interface UseMutationResult<TData, TVars> {
  /**
   * Запускает мутацию. Возвращает результат или undefined при ошибке/отмене:
   * ошибка уже лежит в `error`, отвергнутый промис здесь не нужен.
   */
  readonly mutate: (vars: TVars) => Promise<TData | undefined>;
  readonly data: TData | undefined;
  readonly error: unknown;
  readonly isPending: boolean;
  /** Сбрасывает data/error/pending и абортит текущий запрос. */
  readonly reset: () => void;
}

/**
 * Мутация: один активный запрос за раз. Новый `mutate` абортит предыдущий;
 * размонтирование компонента тоже абортит — поздний ответ не пишет в state.
 */
export function useMutation<TData, TVars>(
  mutator: MutationMutator<TData, TVars>,
): UseMutationResult<TData, TVars> {
  const [data, setData] = useState<TData | undefined>(undefined);
  const [error, setError] = useState<unknown>(undefined);
  const [isPending, setIsPending] = useState(false);

  const mutatorRef = useLatestRef(mutator);
  const controllerRef = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const disposed = useRef(false);

  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
      controllerRef.current?.abort();
    };
  }, []);

  const mutate = useCallback(async (vars: TVars): Promise<TData | undefined> => {
    if (disposed.current) return undefined;

    controllerRef.current?.abort();

    const controller = new AbortController();
    controllerRef.current = controller;
    const current = (sequence.current += 1);

    setIsPending(true);
    setError(undefined);

    try {
      const result = await mutatorRef.current(vars, controller.signal);
      if (current !== sequence.current || controller.signal.aborted) return undefined;

      setData(result);
      setIsPending(false);
      return result;
    } catch (cause) {
      if (current !== sequence.current || controller.signal.aborted || isAbortError(cause)) {
        return undefined;
      }

      setError(cause);
      setIsPending(false);
      return undefined;
    }
  }, []);

  const reset = useCallback(() => {
    controllerRef.current?.abort();
    sequence.current += 1;
    setIsPending(false);
    setData(undefined);
    setError(undefined);
  }, []);

  return { mutate, data, error, isPending, reset };
}
