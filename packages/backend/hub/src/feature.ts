import {
  defineFeature,
  type FeatureDefinition,
  type FeatureHealth,
  type SocketHandler,
  type WebSocketMessageSchemas,
} from '@angarika/core';
import type { Hub } from './hub.js';

export interface HubFeatureWebSocketOptions {
  readonly path: string;
  readonly handler: SocketHandler;
  readonly messages?: WebSocketMessageSchemas;
  readonly description?: string;
}

export interface HubFeatureDeps {
  readonly hub: Hub;
  /** Если задан, фича монтирует WS-маршрут; сам handler остаётся у хоста. */
  readonly webSocket?: HubFeatureWebSocketOptions;
}

/**
 * Feature-привязка hub: additive WS route и drainHistory() в stop().
 * Hub/соединения принадлежат хосту; фича не закрывает их.
 */
export function createHubFeature(): FeatureDefinition<HubFeatureDeps> {
  return defineFeature({
    name: 'hub',
    create(deps) {
      let started = false;
      return {
        routes:
          deps.webSocket === undefined
            ? []
            : [
                {
                  method: 'WS' as const,
                  path: deps.webSocket.path,
                  handler: deps.webSocket.handler,
                  ...(deps.webSocket.messages === undefined
                    ? {}
                    : { messages: deps.webSocket.messages }),
                  ...(deps.webSocket.description === undefined
                    ? {}
                    : { description: deps.webSocket.description }),
                },
              ],
        start() {
          started = true;
          return Promise.resolve();
        },
        async stop() {
          started = false;
          await deps.hub.drainHistory();
        },
        health(): Promise<FeatureHealth> {
          return Promise.resolve({
            status: started ? 'ok' : 'unavailable',
            checks: { lifecycle: started ? 'ok' : 'unavailable' },
          });
        },
      };
    },
  });
}
