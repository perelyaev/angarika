import type { Context, Params } from './context.js';

export type Handler = (ctx: Context) => unknown;

/**
 * 'WS' — отдельный метод в том же trie, а не вторая таблица маршрутизации.
 * GET /chat и WS /chat легально сосуществуют: это разные методы на одном узле.
 */
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' | 'WS';

interface Node {
  static: Map<string, Node>;
  param?: { name: string; node: Node };
  wildcard?: Node;
  handlers: Map<Method, Handler>;
}

export interface Match {
  handler: Handler;
  params: Params;
}

function createNode(): Node {
  return { static: new Map(), handlers: new Map() };
}

function segments(path: string): string[] {
  return path.split('/').filter((part) => part.length > 0);
}

/**
 * Trie-роутер: статические сегменты, `:param` и `*` (остаток пути).
 * Без внешних зависимостей; сложность поиска — O(длина пути).
 */
export class Router {
  private readonly root = createNode();
  private wsRoutes = 0;

  add(method: Method, path: string, handler: Handler): void {
    if (method === 'WS') this.wsRoutes += 1;
    let node = this.root;

    for (const segment of segments(path)) {
      if (segment === '*') {
        node.wildcard ??= createNode();
        node = node.wildcard;
        continue;
      }

      if (segment.startsWith(':')) {
        const name = segment.slice(1);
        node.param ??= { name, node: createNode() };
        node = node.param.node;
        continue;
      }

      let next = node.static.get(segment);
      if (!next) {
        next = createNode();
        node.static.set(segment, next);
      }
      node = next;
    }

    node.handlers.set(method, handler);
  }

  match(method: string, path: string): Match | null {
    const parts = segments(path);
    return this.walk(this.root, parts, 0, {}, method as Method);
  }

  /** Есть ли WS-роуты: нужно транспорту для диагностики при старте. */
  hasWebSocketRoutes(): boolean {
    return this.wsRoutes > 0;
  }

  private walk(
    node: Node,
    parts: string[],
    index: number,
    params: Params,
    method: Method,
  ): Match | null {
    if (index === parts.length) {
      const handler = node.handlers.get(method);
      if (handler) return { handler, params };

      // HEAD обслуживаем GET-ом.
      if (method === 'HEAD') {
        const get = node.handlers.get('GET');
        if (get) return { handler: get, params };
      }

      return null;
    }

    const segment = parts[index];
    if (segment === undefined) return null;

    const staticNode = node.static.get(segment);
    if (staticNode) {
      const found = this.walk(staticNode, parts, index + 1, params, method);
      if (found) return found;
    }

    if (node.param) {
      const found = this.walk(
        node.param.node,
        parts,
        index + 1,
        { ...params, [node.param.name]: segment },
        method,
      );
      if (found) return found;
    }

    if (node.wildcard) {
      const handler =
        node.wildcard.handlers.get(method) ??
        (method === 'HEAD' ? node.wildcard.handlers.get('GET') : undefined);

      if (handler) {
        return { handler, params: { ...params, '*': parts.slice(index).join('/') } };
      }
    }

    return null;
  }
}
