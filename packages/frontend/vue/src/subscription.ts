import {
  isRef,
  onMounted,
  onScopeDispose,
  shallowRef,
  watch,
  type Ref,
  type WatchSource,
} from 'vue';

/**
 * Адаптер поверх сгенерированного WS-клиента (`ws.ts`).
 *
 * Генератор `generateClient` для WS-роутов создаёт функцию
 * `connect<Name>(url, factory, handlers) → { send, close }`. Адаптер не меняет
 * этот контракт: потребитель оборачивает `connect<Name>` в
 * `SubscriptionConnector`, а composable управляет жизненным циклом соединения.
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
  /** false (или ref(false)) — не подключаться. */
  readonly enabled?: boolean | Ref<boolean>;
  /** Watch-источники: изменение пересоздаёт соединение. */
  readonly deps?: readonly WatchSource<unknown>[];
  readonly onMessage?: (message: TMessage) => void;
  readonly onError?: (error: unknown) => void;
  readonly onClose?: (code: number, reason: string) => void;
}

export interface UseSubscriptionResult<TMessage, TSend = unknown> {
  /** Последнее полученное сообщение; сбрасывается при переподключении. */
  readonly data: Ref<TMessage | undefined>;
  /** Ошибка создания соединения (не ошибка отдельного сообщения). */
  readonly error: Ref<unknown>;
  readonly isConnected: Ref<boolean>;
  /** Отправка сообщения; no-op, если соединения нет. */
  readonly send: (message: TSend) => void;
  readonly close: (code?: number, reason?: string) => void;
  /** Пересоздать соединение (ручной reconnect, без backoff). */
  readonly reconnect: () => void;
}

/**
 * Подписка на WS-события через сгенерированный клиент: connect в `onMounted`,
 * close в `onScopeDispose`/при смене deps/при ручном переподключении.
 * SSR-safe: на сервере `onMounted`/`watch` не срабатывают, поэтому соединение
 * не открывается, а `isConnected` в SSR всегда false.
 */
export function useSubscription<TMessage, TSend = unknown>(
  connector: SubscriptionConnector<TMessage, TSend>,
  options: UseSubscriptionOptions<TMessage> = {},
): UseSubscriptionResult<TMessage, TSend> {
  const data = shallowRef<TMessage | undefined>(undefined);
  const error = shallowRef<unknown>(undefined);
  const isConnected = shallowRef(false);
  const attempt = shallowRef(0);

  let connection: SubscriptionConnection<TSend> | null = null;
  let sequence = 0;
  let disposed = false;
  let mounted = false;

  // Функции вместо флагов: TS иначе сужает `disposed`/`mounted` до литералов
  // (присваивание живёт в другом замыкании), и условия выглядят мёртвыми.
  const isDisposed = (): boolean => disposed;
  const isMounted = (): boolean => mounted;
  const isEnabled = (): boolean =>
    isRef(options.enabled) ? options.enabled.value : options.enabled !== false;

  const teardown = (code?: number, reason?: string): void => {
    const current = connection;
    connection = null;
    isConnected.value = false;
    if (current === null) return;

    try {
      current.close(code, reason);
    } catch {
      // Сокет мог закрыться сам: cleanup не должен ломать scope dispose.
    }
  };

  const connectNow = (): void => {
    if (isDisposed() || !isEnabled()) {
      teardown();
      return;
    }

    teardown();

    const current = (sequence += 1);
    data.value = undefined;
    error.value = undefined;

    let next: SubscriptionConnection<TSend>;
    try {
      next = connector({
        onMessage: (message) => {
          if (isDisposed() || current !== sequence) return;

          data.value = message;
          options.onMessage?.(message);
        },
        onClose: (code, reason) => {
          if (isDisposed() || current !== sequence) return;

          connection = null;
          isConnected.value = false;
          options.onClose?.(code, reason);
        },
      });
    } catch (cause) {
      if (isDisposed() || current !== sequence) return;

      error.value = cause;
      isConnected.value = false;
      options.onError?.(cause);
      return;
    }

    // Подписку отменили, пока connector открывался, — соединение не течёт.
    if (isDisposed() || current !== sequence) {
      try {
        next.close();
      } catch {
        // Уже закрыто.
      }
      return;
    }

    connection = next;
    isConnected.value = true;
  };

  const sources: WatchSource<unknown>[] = [() => isEnabled(), () => attempt.value];
  for (const source of options.deps ?? []) sources.push(source);

  watch(
    sources,
    () => {
      if (!isMounted()) return;
      connectNow();
    },
    { flush: 'pre' },
  );

  onMounted(() => {
    mounted = true;
    connectNow();
  });

  onScopeDispose(() => {
    disposed = true;
    teardown();
  });

  const send = (message: TSend): void => {
    connection?.send(message);
  };

  const close = (code?: number, reason?: string): void => {
    teardown(code, reason);
  };

  const reconnect = (): void => {
    attempt.value += 1;
  };

  return { data, error, isConnected, send, close, reconnect };
}
