import { createContext, useContext, type ReactElement, type ReactNode } from 'react';

/** Маркер «провайдера нет»: отличает отсутствие от client === undefined. */
const MISSING = Symbol('angarika:no-provider');

const AngarikaContext = createContext<unknown>(MISSING);

export interface AngarikaProviderProps {
  /** Клиент из `@angarika/client-generator` (результат `createClient(...)`). */
  readonly client: unknown;
  readonly children?: ReactNode;
}

/**
 * Кладёт клиент в React-контекст. Клиент — обычный объект: адаптер не знает
 * о транспорте и не создаёт его сам, поэтому тесты подставляют фейк.
 */
export function AngarikaProvider({ client, children }: AngarikaProviderProps): ReactElement {
  return <AngarikaContext.Provider value={client}>{children}</AngarikaContext.Provider>;
}

/**
 * Клиент из ближайшего `AngarikaProvider`. Вне провайдера — осознанная ошибка.
 * Тип выбирает вызывающий: адаптер не может знать форму сгенерированного клиента.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- generic is the public contract: caller supplies the client type
export function useAngarika<TClient = unknown>(): TClient {
  const client = useContext(AngarikaContext);

  if (client === MISSING) {
    throw new Error('useAngarika: оберните дерево в <AngarikaProvider client={...}>');
  }

  return client as TClient;
}
