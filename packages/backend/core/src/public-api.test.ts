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
        "REQUEST_ID_PATTERN",
        "Router",
        "SEND_BACKPRESSURED",
        "SEND_CLOSED",
        "SEND_OK",
        "SchemaIssuesError",
        "VERSION",
        "createApp",
        "createRequestId",
        "decodeBase64Url",
        "defaultMessages",
        "defineFeature",
        "encodeBase64Url",
        "errorCodes",
        "isLogLevel",
        "isValidCloseCode",
        "logLevelWeight",
        "nullLogger",
        "operationIdOf",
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
