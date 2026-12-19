import type { RouteMethod } from './app.js';
import type { Handler } from './router.js';
import type { SocketHandler, WebSocketMessageSchemas } from './ws.js';

export type FeatureHealthStatus = 'ok' | 'degraded' | 'unavailable';

export interface FeatureHealth {
  readonly status: FeatureHealthStatus;
  readonly checks?: Readonly<Record<string, FeatureHealthStatus>>;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface FeatureHttpRoute {
  readonly method: Exclude<RouteMethod, 'HEAD' | 'OPTIONS'>;
  readonly path: string;
  readonly handler: Handler;
  readonly rawBody?: boolean;
  readonly description?: string;
}

export interface FeatureWebSocketRoute {
  readonly method: 'WS';
  readonly path: string;
  readonly handler: SocketHandler;
  readonly messages?: WebSocketMessageSchemas;
  readonly description?: string;
}

export type FeatureRoute = FeatureHttpRoute | FeatureWebSocketRoute;

/** Структурная декларация миграции; SQL исполняет хост через раннер. */
export interface FeatureMigration {
  readonly id: string;
  readonly up: string;
  readonly down?: string;
  readonly checksum?: string;
  readonly sourcePath?: string;
}

export interface FeatureInstance {
  readonly routes?: readonly FeatureRoute[];
  readonly migrations?: readonly FeatureMigration[];
  start?(): Promise<void>;
  stop?(): Promise<void>;
  health?(): FeatureHealth | Promise<FeatureHealth>;
}

export interface FeatureDefinition<Deps extends object> {
  /** Только диагностика; по имени ничего не ищется и не разрешается. */
  readonly name: string;
  create(deps: Deps): FeatureInstance;
}

export function defineFeature<Deps extends object>(
  definition: FeatureDefinition<Deps>,
): FeatureDefinition<Deps> {
  if (typeof definition.name !== 'string' || definition.name.trim() === '') {
    throw new TypeError('defineFeature: name должен быть непустой строкой');
  }
  if (typeof definition.create !== 'function') {
    throw new TypeError('defineFeature: create должен быть функцией');
  }
  return definition;
}
