/**
 * Минимальный контракт запроса, который нужно ядру.
 *
 * Настоящий `Request` ему удовлетворяет, поэтому публичный fetch-путь работает
 * как раньше. Но адаптер может отдать и лёгкий объект: на горячем пути
 * конструирование `Request` стоит дороже обработки запроса.
 */
export interface HeadersLike {
  get(name: string): string | null;
  has(name: string): boolean;
}

export interface RequestLike {
  readonly url: string;
  readonly method: string;
  /** Готовый путь без query. Транспорт может отдать его, чтобы ядро не парсило URL. */
  readonly pathname?: string;
  readonly headers: HeadersLike;
  text(): Promise<string>;
}

/**
 * «Сырой» ответ: данные, которые ядро отдаёт транспорту.
 *
 * Fetch-путь превращает его в `Response`, Node-адаптер пишет прямо в сокет.
 * Так ядро не создаёт `Response` и не читает его поток на каждом запросе.
 */
export interface RawResponse {
  status: number;
  statusText?: string;
  headers: readonly (readonly [string, string])[];
  /**
   * Тело строкой — самый дешёвый путь. Uint8Array<ArrayBuffer> нужен для
   * хендлеров, вернувших Response: его поток приходится прочитать заранее.
   */
  body: string | Uint8Array<ArrayBuffer> | null;
}
