/**
 * Кэш тел для Response, которые ядро создало само.
 *
 * ctx.json/ctx.text возвращают настоящий Response — это публичный контракт.
 * Но его тело мы только что собрали строкой, и читать поток обратно
 * (arrayBuffer) — лишняя копия и лишний тик. Поэтому запоминаем тело здесь,
 * а toRawResponse забирает его напрямую. Для чужих Response кэш пуст,
 * и поведение остаётся прежним.
 */
const knownBodies = new WeakMap<Response, string | Uint8Array<ArrayBuffer>>();

export function rememberBody(response: Response, body: string | Uint8Array<ArrayBuffer>): void {
  knownBodies.set(response, body);
}

export function recallBody(response: Response): string | Uint8Array<ArrayBuffer> | undefined {
  return knownBodies.get(response);
}
