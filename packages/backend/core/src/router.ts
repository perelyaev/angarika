import type { ErrorCode } from './errors.js';
import { operationIdOf } from './naming.js';
import type { Guard } from './auth.js';
import type { Context, Params } from './context.js';
import type { StandardSchemaV1 } from './schema.js';
import type { WebSocketMessageSchemas } from './ws.js';

export type Handler = (ctx: Context) => unknown;

/** Схемы входа и ответа для роута: Standard Schema, проверяются после middleware. */
export interface RouteSchemas {
  body?: StandardSchemaV1;
  query?: StandardSchemaV1;
  headers?: StandardSchemaV1;
  /** Схема ответа — только метаданные для артефактов, без рантайм-валидации. */
  response?: StandardSchemaV1;
  /** Dev-проверка ответа; включается ядром/роутом, не генераторами. */
  validateResponse?: boolean;
  /**
   * Query-ключи, которые приходят повторяющимися параметрами и должны стать
   * массивами. Standard Schema не даёт интроспекции типа, поэтому список явный.
   */
  queryArrays?: readonly string[];
}

/**
 * 'WS' — отдельный метод в том же trie, а не вторая таблица маршрутизации.
 * GET /chat и WS /chat легально сосуществуют: это разные методы на одном узле.
 */
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' | 'WS';

/** Порядок методов в заголовке Allow: как в справочниках, а не как в Map. */
const METHOD_ORDER: readonly Method[] = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
];

/**
 * Одна запись на метод: handler, схемы и guards вместе.
 *
 * Раньше это были две Map на узел (handlers и schemas) — два поиска на матч
 * и лишняя память. Для IR (инспекции роутов) схемы и guards нужны рядом.
 */
interface RouteEntry {
  handler: Handler;
  schemas?: RouteSchemas;
  guards?: readonly Guard[];
  description?: string;
  messages?: WebSocketMessageSchemas;
  /** Коды ошибок маршрута: питают errors.ts клиента и документацию. */
  errors?: readonly ErrorCode[];
}

interface Node {
  static: Map<string, Node>;
  param?: { name: string; node: Node };
  wildcard?: Node;
  routes: Map<Method, RouteEntry>;
}

export interface Match {
  handler: Handler;
  params: Params;
  /** Шаблон маршрута (`/users/:id`), а не сырой pathname. */
  pattern?: string;
  schemas?: RouteSchemas;
  guards?: readonly Guard[];
}

/** Метаданные guard'а для IR: только данные, функции не утекают. */
export interface GuardInfo {
  readonly name: string;
  readonly roles?: readonly string[];
}

/** Информация о роуте для IR: без рантайма, только данные для генераторов. */
export interface RouteInfo {
  method: Method;
  path: string;
  schemas?: RouteSchemas;
  guards?: readonly GuardInfo[];
  description?: string;
  /** Только для WS: схемы сообщений канала — вход генератора клиента. */
  messages?: WebSocketMessageSchemas;
  /** Коды ошибок, которые маршрут может вернуть (кроме общих 400/500). */
  errors?: readonly ErrorCode[];
}

function createNode(): Node {
  return { static: new Map(), routes: new Map() };
}

function segments(path: string): string[] {
  return path.split('/').filter((part) => part.length > 0);
}

/**
 * Проверка формы пути на регистрации: параметры, wildcard и их позиции.
 *
 * - `:param` — только целый сегмент с именем из `[A-Za-z0-9_]`; `x:y` —
 *   статический сегмент, и генератор клиента обязан понимать это так же;
 * - `*` — только отдельный последний сегмент: иначе маршрут попадает в IR,
 *   но не матчится никогда (сегменты после wildcard недостижимы);
 * - одинаковые имена параметров запрещены: иначе значение молча
 *   перезаписывается, а клиент получает неверный URL.
 */
function assertRoutePath(path: string): void {
  const parts = segments(path);
  const seen = new Set<string>();

  parts.forEach((segment, index) => {
    if (segment === '*') {
      if (index !== parts.length - 1) {
        throw new TypeError(`Wildcard '*' допустим только последним сегментом пути ${path}`);
      }
      return;
    }

    if (segment.includes('*')) {
      throw new TypeError(`Wildcard '*' должен быть отдельным сегментом пути ${path}`);
    }

    if (!segment.startsWith(':')) return;

    const name = segment.slice(1);

    if (!/^[A-Za-z0-9_]+$/u.test(name)) {
      throw new TypeError(
        `Некорректное имя параметра «${name}» в пути ${path}: допустимы буквы, цифры и _`,
      );
    }

    if (seen.has(name)) {
      throw new TypeError(`Дубликат параметра :${name} в пути ${path}`);
    }

    seen.add(name);
  });
}

/**
 * Trie-роутер: статические сегменты, `:param` и `*` (остаток пути).
 * Без внешних зависимостей; сложность поиска — O(длина пути).
 */
export class Router {
  private readonly root = createNode();
  private readonly operationIds = new Map<string, string>();
  private wsRoutes = 0;

  add(
    method: Method,
    path: string,
    handler: Handler,
    schemas?: RouteSchemas,
    guards?: readonly Guard[],
    description?: string,
    messages?: WebSocketMessageSchemas,
    errors?: readonly ErrorCode[],
  ): void {
    assertRoutePath(path);

    // Wildcard-роуты не попадают в MCP/OpenAPI-имена как отдельные инструменты;
    // их operationId может совпасть с точным роутом (/files/* и /files).
    if (method !== 'WS' && !path.includes('*')) {
      const operationId = operationIdOf(method, path);
      const identity = `${method} ${path}`;
      const existing = this.operationIds.get(operationId);

      if (existing !== undefined && existing !== identity) {
        throw new TypeError(`Коллизия operationId «${operationId}»: ${existing} и ${identity}`);
      }

      this.operationIds.set(operationId, identity);
    }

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

    const entry: RouteEntry = { handler };
    if (schemas !== undefined) entry.schemas = schemas;
    if (guards !== undefined) entry.guards = guards;
    if (description !== undefined) entry.description = description;
    if (messages !== undefined) entry.messages = messages;
    if (errors !== undefined) entry.errors = errors;

    // Дубликат — ошибка регистрации, а не «последний выигрывает»: иначе
    // хендлер молча теряется, а IR показывает только один маршрут.
    if (node.routes.has(method)) {
      throw new TypeError(`Роут ${method} ${path} уже зарегистрирован`);
    }

    node.routes.set(method, entry);
  }

  match(method: string, path: string): Match | null {
    const parts = segments(path);
    return this.walk(this.root, parts, 0, {}, method as Method, '');
  }

  /**
   * Методы, зарегистрированные для пути (без WS), в порядке `Allow`.
   *
   * Нужен только на промахе по методу: 405 вместо 404, когда путь существует.
   * Приоритет тот же, что у match: static → :param → *. Пустой массив — пути нет.
   * Guards не учитываются: 405 не должен зависеть от авторизации.
   */
  allowedMethods(path: string): readonly Method[] {
    const parts = segments(path);
    const found = new Set<Method>();
    this.collectMethods(this.root, parts, 0, found);

    return METHOD_ORDER.filter((method) => found.has(method));
  }

  /** Есть ли WS-роуты: нужно транспорту для диагностики при старте. */
  hasWebSocketRoutes(): boolean {
    return this.wsRoutes > 0;
  }

  /** IR: один обход trie — карта путей, методов и схем для генераторов. */
  inspect(): RouteInfo[] {
    const result: RouteInfo[] = [];

    const visit = (node: Node, path: string): void => {
      for (const [method, entry] of node.routes) {
        const info: RouteInfo = { method, path: path === '' ? '/' : path };
        if (entry.schemas !== undefined) info.schemas = entry.schemas;
        if (entry.guards !== undefined) info.guards = toGuardInfo(entry.guards);
        if (entry.description !== undefined) info.description = entry.description;
        if (entry.messages !== undefined) info.messages = entry.messages;
        if (entry.errors !== undefined) info.errors = entry.errors;
        result.push(info);
      }

      for (const [segment, child] of node.static) visit(child, `${path}/${segment}`);

      if (node.param !== undefined) visit(node.param.node, `${path}/:${node.param.name}`);
      if (node.wildcard !== undefined) visit(node.wildcard, `${path}/*`);
    };

    visit(this.root, '');
    return result;
  }

  private walk(
    node: Node,
    parts: string[],
    index: number,
    params: Params,
    method: Method,
    pattern: string,
  ): Match | null {
    if (index === parts.length) {
      const entry = node.routes.get(method);
      if (entry) return toMatch(entry, params, pattern === '' ? '/' : pattern);

      // HEAD обслуживаем GET-ом.
      if (method === 'HEAD') {
        const get = node.routes.get('GET');
        if (get) return toMatch(get, params, pattern === '' ? '/' : pattern);
      }

      // Wildcard — «остаток пути», и остаток бывает пустым: /assets/* ловит
      // /assets. Конкретный маршрут выше уже проверился — он приоритетнее.
      if (node.wildcard) {
        const wildcard =
          node.wildcard.routes.get(method) ??
          (method === 'HEAD' ? node.wildcard.routes.get('GET') : undefined);

        if (wildcard) {
          return toMatch(wildcard, { ...params, '*': '' }, `${pattern}/*`);
        }
      }

      return null;
    }

    const segment = parts[index];
    if (segment === undefined) return null;

    const staticNode = node.static.get(segment);
    if (staticNode) {
      const found = this.walk(
        staticNode,
        parts,
        index + 1,
        params,
        method,
        `${pattern}/${segment}`,
      );
      if (found) return found;
    }

    if (node.param) {
      const found = this.walk(
        node.param.node,
        parts,
        index + 1,
        { ...params, [node.param.name]: segment },
        method,
        `${pattern}/:${node.param.name}`,
      );
      if (found) return found;
    }

    if (node.wildcard) {
      const entry =
        node.wildcard.routes.get(method) ??
        (method === 'HEAD' ? node.wildcard.routes.get('GET') : undefined);

      if (entry) {
        const match = toMatch(
          entry,
          { ...params, '*': parts.slice(index).join('/') },
          `${pattern}/*`,
        );
        return match;
      }
    }

    return null;
  }

  /**
   * Собирает методы всех веток, которые могут обслужить путь: matcher умеет
   * откатываться с static на :param, поэтому Allow — объединение, а не только
   * первый совпавший узел.
   */
  private collectMethods(node: Node, parts: string[], index: number, out: Set<Method>): void {
    if (index === parts.length) {
      addNodeMethods(node, out);
      if (node.wildcard !== undefined) addNodeMethods(node.wildcard, out);
      return;
    }

    const segment = parts[index];
    if (segment === undefined) return;

    const staticNode = node.static.get(segment);
    if (staticNode !== undefined) this.collectMethods(staticNode, parts, index + 1, out);

    if (node.param !== undefined) this.collectMethods(node.param.node, parts, index + 1, out);

    if (node.wildcard !== undefined) addNodeMethods(node.wildcard, out);
  }
}

/** Методы узла без WS; HEAD подразумевается, если есть GET. */
function addNodeMethods(node: Node, out: Set<Method>): void {
  for (const method of node.routes.keys()) {
    if (method !== 'WS') out.add(method);
  }
  if (node.routes.has('GET')) out.add('HEAD');
}

function toMatch(entry: RouteEntry, params: Params, pattern: string): Match {
  const match: Match = { handler: entry.handler, params, pattern };
  if (entry.schemas !== undefined) match.schemas = entry.schemas;
  if (entry.guards !== undefined) match.guards = entry.guards;
  return match;
}

/** Guards -> сериализуемые метаданные: IR не должен видеть функции. */
function toGuardInfo(guards: readonly Guard[]): GuardInfo[] {
  return guards.map((guard) =>
    guard.roles === undefined ? { name: guard.name } : { name: guard.name, roles: guard.roles },
  );
}
