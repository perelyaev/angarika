import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { VERSION } from '@angarika/backend-core';
import { generateClient } from '@angarika/backend-client';
import { generateTools } from '@angarika/backend-mcp';
import { generateOpenApi } from '@angarika/backend-openapi';
import { createDemoApp } from '../../demo/backend/app.js';

const directory = fileURLToPath(new URL('../static/playground', import.meta.url));

const toJsonSchema = (schema: unknown): Record<string, unknown> =>
  z.toJSONSchema(schema as z.ZodType);

/** Playground — те же артефакты, что демо; гейт не даёт им протухнуть. */
describe('побайтовый гейт playground', () => {
  it('артефакты воспроизводятся из IR демо-приложения', async () => {
    const routes = createDemoApp().routes();
    const openapi = generateOpenApi(routes, {
      info: { title: 'Angarika demo', version: VERSION },
      toJsonSchema,
    });
    const generated: Record<string, string> = {
      'openapi.json': `${JSON.stringify(openapi, null, 2)}\n`,
      'mcp-tools.json': `${JSON.stringify(generateTools(routes, { toJsonSchema }), null, 2)}\n`,
      ...generateClient(routes, { toJsonSchema }),
    };

    for (const [name, content] of Object.entries(generated)) {
      expect(await readFile(join(directory, name), 'utf8'), name).toBe(content);
    }
  });
});
