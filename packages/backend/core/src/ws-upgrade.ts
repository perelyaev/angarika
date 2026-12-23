import { Context } from './context.js';
import { toRawErrorResponse } from './errors.js';
import type { RequestLike } from './http.js';
import { runMiddleware } from './middleware.js';
import { decodeParams } from './params.js';
import {
  filterHandshakeHeaders,
  inboundRequestId,
  nextRequestId,
  offeredSubprotocols,
} from './request-helpers.js';
import type { RequestPipelineDeps } from './request-pipeline.js';
import type { SocketHandler, UpgradeDecision } from './ws.js';

/**
 * WebSocket upgrade: тот же middleware-пайплайн и guards, что у HTTP.
 * WS-хендлер здесь не вызывается — его вызовет транспорт после 101.
 */
export async function upgradeWebSocket(
  deps: RequestPipelineDeps,
  request: RequestLike,
): Promise<UpgradeDecision> {
  const requestId = inboundRequestId(request) ?? nextRequestId();
  const url = new URL(request.url);
  const pathname = request.pathname ?? url.pathname;

  try {
    const match = deps.router.match('WS', pathname);
    const ctx = new Context(
      request,
      match === null ? {} : decodeParams(match.params, deps.messages),
      requestId,
      deps.messages,
      deps.auth,
    );

    if (!match) {
      throw deps.notFound;
    }

    const result = await runMiddleware(
      ctx,
      deps.middlewares,
      () => Promise.resolve(),
      deps.messages,
    );

    if (!result.reached) {
      return {
        type: 'reject',
        response: {
          status: 403,
          headers: [
            ['content-type', 'application/json; charset=utf-8'],
            ['x-request-id', requestId],
          ],
          body: JSON.stringify({
            ok: false,
            error: deps.messages.upgrade_forbidden,
            code: 'forbidden',
            requestId,
          }),
        },
      };
    }

    if (match.guards !== undefined) {
      for (const guard of match.guards) guard.check(ctx);
    }

    const options = ctx.webSocketOptions;
    const allowedOrigins = options?.allowedOrigins;

    if (allowedOrigins !== undefined) {
      const origin = request.headers.get('origin');
      const allowed =
        origin !== null && (allowedOrigins.includes('*') || allowedOrigins.includes(origin));

      if (!allowed) {
        return {
          type: 'reject',
          response: {
            status: 403,
            headers: [
              ['content-type', 'application/json; charset=utf-8'],
              ['x-request-id', requestId],
            ],
            body: JSON.stringify({
              ok: false,
              error: deps.messages.upgrade_forbidden,
              code: 'forbidden',
              requestId,
            }),
          },
        };
      }
    }

    const subprotocol = options?.subprotocol;

    if (subprotocol !== undefined && !offeredSubprotocols(request).includes(subprotocol)) {
      return {
        type: 'reject',
        response: {
          status: 400,
          headers: [
            ['content-type', 'application/json; charset=utf-8'],
            ['x-request-id', requestId],
          ],
          body: JSON.stringify({
            ok: false,
            error: deps.messages.invalid_subprotocol,
            code: 'invalid_subprotocol',
            requestId,
          }),
        },
      };
    }

    const handshakeHeaders = filterHandshakeHeaders(options?.headers);

    return {
      type: 'accept',
      handler: match.handler as unknown as SocketHandler,
      requestId,
      handshake: {
        params: match.params,
        query: url.searchParams,
        headers: request.headers,
        principal: ctx.principal,
      },
      ...(subprotocol === undefined ? {} : { subprotocol }),
      ...(handshakeHeaders.length === 0 ? {} : { headers: handshakeHeaders }),
    };
  } catch (error) {
    return { type: 'reject', response: toRawErrorResponse(error, requestId, deps.messages) };
  }
}
