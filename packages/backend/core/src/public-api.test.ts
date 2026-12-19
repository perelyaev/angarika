import { describe, expect, it } from 'vitest';
import * as core from './index.js';

describe('публичный API core', () => {
  it('не меняется незаметно: golden-снапшот экспортов', () => {
    expect(Object.keys(core).sort()).toMatchInlineSnapshot(`
      [
        "App",
        "AsyncSchemaError",
        "Context",
        "HttpError",
        "MemoryRateLimit",
        "Metrics",
        "REQUEST_ID_PATTERN",
        "Router",
        "SEND_BACKPRESSURED",
        "SEND_CLOSED",
        "SEND_OK",
        "SchemaIssuesError",
        "VERSION",
        "cors",
        "createApp",
        "createMemoryRateLimit",
        "createRequestId",
        "decodeBase64Url",
        "defaultMessages",
        "defineFeature",
        "encodeBase64Url",
        "errorCodes",
        "installCors",
        "isLogLevel",
        "isValidCloseCode",
        "logLevelWeight",
        "nullLogger",
        "operationIdOf",
        "rateLimit",
        "requireAuth",
        "requireRole",
        "runMiddleware",
        "schemaIssuesError",
        "toErrorResponse",
        "toRawErrorResponse",
      ]
    `);
  });
});
