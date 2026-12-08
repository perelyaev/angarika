import { inject, provide, type App, type InjectionKey, type Plugin } from 'vue';

/** Маркер «клиент не передан»: отличает отсутствие от client === undefined. */
const MISSING = Symbol('angarika:no-client');

const ANGARIKA_KEY: InjectionKey<unknown> = Symbol('angarika:client');

/**
 * Плагин уровня приложения: `app.use(createAngarikaPlugin(client))`.
 * Клиент — обычный объект, поэтому тесты подставляют фейк.
 */
export function createAngarikaPlugin(client: unknown): Plugin {
  return {
    install(app: App): void {
      app.provide(ANGARIKA_KEY, client);
    },
  };
}

/**
 * Точечный provide в `setup()` — для случаев, когда плагин не ставят.
 * Вне setup Vue выбросит собственное предупреждение.
 */
export function provideAngarika(client: unknown): void {
  provide(ANGARIKA_KEY, client);
}

/**
 * Клиент из плагина/`provideAngarika`. Вне provide — осознанная ошибка.
 * Тип выбирает вызывающий: адаптер не может знать форму сгенерированного клиента.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- generic is the public contract: caller supplies the client type
export function useAngarika<TClient = unknown>(): TClient {
  const client = inject<unknown>(ANGARIKA_KEY, MISSING);

  if (client === MISSING) {
    throw new Error(
      'useAngarika: установите createAngarikaPlugin(app) или вызовите provideAngarika(client) в setup()',
    );
  }

  return client as TClient;
}
