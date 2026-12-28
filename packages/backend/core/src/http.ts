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
  /** IP клиента, вычисленный транспортом с учётом trusted proxy. */
  readonly ip?: string;
  /**
   * Хост из запроса (Host/`:authority`). Транспорт валидирует значение и
   * возвращает null, если заголовка нет или он не похож на хост. В `url`
   * хост не подставляется: путь не должен зависеть от контролируемой строки.
   */
  readonly host?: string | null;
  /** Готовый путь без query. Транспорт может отдать его, чтобы ядро не парсило URL. */
  readonly pathname?: string;
  /** Отменяется при shutdown транспорта; хендлеры могут завершить стрим. */
  readonly signal?: AbortSignal;
  readonly headers: HeadersLike;
  /** Перечислимые заголовки — нужны схемам headers и будущим интеграциям. */
  headersEntries?(): Iterable<readonly [string, string]>;
  text(): Promise<string>;
  /** Сырые байты тела, если транспорт может отдать их без декодирования. */
  arrayBuffer?(): Promise<ArrayBuffer>;
}

/**
 * Тело ответа.
 *
 * Строка и байты — горячий путь: размер известен, Content-Length ставится,
 * копий нет. AsyncIterable — для потоков (файлы, SSE, проксирование):
 * транспорт пишет чанки в сокет без буферизации всего ответа в памяти.
 * Контракт расширен сейчас, пока внешних потребителей нет: добавить вариант
 * позже было бы ломающим изменением.
 */
export type RawBody = string | Uint8Array<ArrayBuffer> | AsyncIterable<Uint8Array> | null;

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
  body: RawBody;
}
