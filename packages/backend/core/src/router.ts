import type { Context, Params } from './context.js';
import type { StandardSchemaV1 } from './schema.js';

export type Handler = (ctx: Context) => unknown;

/** Схемы входа для роута: Standard Schema, проверяются после middleware. */
export interface RouteSchemas {
  body?: StandardSchemaV1;
  query?: StandardSchemaV1;
  headers?: StandardSchemaV1;
}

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
  schemas: Map<Method, RouteSchemas>;
}

export interface Match {
  handler: Handler;
  params: Params;
  schemas?: RouteSchemas;
}

function createNode(): Node {
  return { static: new Map(), handlers: new Map(), schemas: new Map() };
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

  add(method: Method, path: string, handler: Handler, schemas?: RouteSchemas): void {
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

        // Два разных имени параметра на одном уровне — не «переиспользовать
        // узел», а ошибка регистрации: иначе хендлер молча получает
        // ctx.params с чужим ключом и undefined вместо значения.
        if (node.param !== undefined && node.param.name !== name) {
          throw new TypeError(
            `Конфликт имён параметров на одном уровне: :${node.param.name} и :${name}`,
          );
        }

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
    if (schemas !== undefined) node.schemas.set(method, schemas);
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
      if (handler) return this.matchAt(node, handler, params, method);

      // HEAD обслуживаем GET-ом.
      if (method === 'HEAD') {
        const get = node.handlers.get('GET');
        if (get) return this.matchAt(node, get, params, 'GET');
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
        const match: Match = { handler, params: { ...params, '*': parts.slice(index).join('/') } };
        const schemas = node.wildcard.schemas.get(method);
        if (schemas !== undefined) match.schemas = schemas;
        return match;
      }
    }

    return null;
  }

  private matchAt(node: Node, handler: Handler, params: Params, method: Method): Match {
    const match: Match = { handler, params };
    const schemas = node.schemas.get(method);
    if (schemas !== undefined) match.schemas = schemas;
    return match;
  }
}
