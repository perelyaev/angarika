import { useEffect, useRef, type MutableRefObject } from 'react';

/**
 * Ref, который всегда указывает на последнее значение. Нужен, чтобы колбэки
 * (fetcher, onSuccess) не попадали в зависимости эффекта запроса и не вызывали
 * лишний refetch на каждый рендер.
 */
export function useLatestRef<T>(value: T): MutableRefObject<T> {
  const ref = useRef(value);

  useEffect(() => {
    ref.current = value;
  });

  return ref;
}
