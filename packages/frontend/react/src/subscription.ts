import { useCallback, useEffect, useRef, useState } from 'react';
import { EMPTY_DEPS } from './internal.js';
import { useLatestRef } from './use-latest-ref.js';

/**
 * Адаптер поверх сгенерированного WS-клиента (`ws.ts`).
 *
 * Генератор `generateClient` для WS-роутов создаёт функцию
 * `connect<Name>(url, factory, handlers) → { send, close }`. Адаптер не меняет
 * этот контракт: потребитель оборачивает `connect<Name>` в
 * `SubscriptionConnector`, а хук управляет жизненным циклом соединения.
 */

/** Колбэки, которые ожидает сгенерированный `connect<Name>`. */
export interface SubscriptionHandlers<TMessage> {
  readonly onMessage: (message: TMessage) => void;
  readonly onClose: (code: number, reason: string) => void;
}

/** Возврат сгенерированного `connect<Name>`: отправка и закрытие. */
export interface SubscriptionConnection<TSend> {
  readonly send: (message: TSend) => void;
  readonly close: (code?: number, reason?: string) => void;
}

/** Обвязка сгенерированного `connect<Name>` под контракт адаптера. */
export type SubscriptionConnector<TMessage, TSend = unknown> = (
  handlers: SubscriptionHandlers<TMessage>,
) => SubscriptionConnection<TSend>;

export interface UseSubscriptionOptions<TMessage> {
  /** false — не подключаться (например, пока нет roomId). */
  readonly enabled?: boolean;
  /** Значения, при изменении которых соединение пересоздаётся. */
  readonly deps?: readonly unknown[];
  readonly onMessage?: (message: TMessage) => void;
  readonly onError?: (error: unknown) => void;
  readonly onClose?: (code: number, reason: string) => void;
}

export interface UseSubscriptionResult<TMessage, TSend = unknown> {
  /** Последнее полученное сообщение; сбрасывается при переподключении. */
  readonly data: TMessage | undefined;
  /** Ошибка создания соединения (не ошибка отдельного сообщения). */
  readonly error: unknown;
  readonly isConnected: boolean;
  /** Отправка сообщения; no-op, если соединения нет. */
  readonly send: (message: TSend) => void;
  readonly close: (code?: number, reason?: string) => void;
  /** Пересоздать соединение (ручной reconnect, без backoff). */
  readonly reconnect: () => void;
}

/**
 * Подписка на WS-события через сгенерированный клиент:
 * connect при mount, close при unmount/смене deps/ручном переподключении.
 * StrictMode-safe (дубль эффекта закрывается) и SSR-safe (эффекты не идут
 * на сервере — `isConnected` в SSR всегда false).
 */
export function useSubscription<TMessage, TSend = unknown>(
  connector: SubscriptionConnector<TMessage, TSend>,
  options: UseSubscriptionOptions<TMessage> = {},
): UseSubscriptionResult<TMessage, TSend> {
  const { enabled = true, deps = EMPTY_DEPS } = options;

  const [data, setData] = useState<TMessage | undefined>(undefined);
  const [error, setError] = useState<unknown>(undefined);
  const [isConnected, setIsConnected] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const connectorRef = useLatestRef(connector);
  const onMessageRef = useLatestRef(options.onMessage);
  const onErrorRef = useLatestRef(options.onError);
  const onCloseRef = useLatestRef(options.onClose);

  const connectionRef = useRef<SubscriptionConnection<TSend> | null>(null);
  const sequence = useRef(0);

  useEffect(() => {
    if (!enabled) {
      setIsConnected(false);
      return undefined;
    }

    const current = (sequence.current += 1);
    let cancelled = false;
    // Функция, а не флаг: TS иначе сужает cancelled до литерала false.
    const isCancelled = (): boolean => cancelled;

    setData(undefined);
    setError(undefined);
    setIsConnected(false);

    const closeQuietly = (connection: SubscriptionConnection<TSend> | null): void => {
      if (connection === null) return;
      try {
        connection.close();
      } catch {
        // Сокет мог закрыться сам: cleanup не должен ломать размонтирование.
      }
    };

    let connection: SubscriptionConnection<TSend>;
    try {
      connection = connectorRef.current({
        onMessage: (message) => {
          if (isCancelled() || current !== sequence.current) return;

          setData(message);
          onMessageRef.current?.(message);
        },
        onClose: (code, reason) => {
          if (isCancelled() || current !== sequence.current) return;

          connectionRef.current = null;
          setIsConnected(false);
          onCloseRef.current?.(code, reason);
        },
      });
    } catch (cause) {
      if (isCancelled() || current !== sequence.current) return undefined;

      setIsConnected(false);
      setError(cause);
      onErrorRef.current?.(cause);
      return undefined;
    }

    // Эффект отменили, пока connector открывался, — соединение не должно утечь.
    if (isCancelled() || current !== sequence.current) {
      closeQuietly(connection);
      return undefined;
    }

    connectionRef.current = connection;
    setIsConnected(true);

    return () => {
      cancelled = true;
      connectionRef.current = null;
      closeQuietly(connection);
    };
    // deps — часть публичного контракта хука (как у useEffect).
  }, [enabled, attempt, ...deps]);

  const send = useCallback((message: TSend) => {
    connectionRef.current?.send(message);
  }, []);

  const close = useCallback((code?: number, reason?: string) => {
    const connection = connectionRef.current;
    connectionRef.current = null;
    setIsConnected(false);
    if (connection === null) return;

    try {
      connection.close(code, reason);
    } catch {
      // Мы закрываем соединение намеренно: повторное закрытие безопасно.
    }
  }, []);

  const reconnect = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  return { data, error, isConnected, send, close, reconnect };
}
