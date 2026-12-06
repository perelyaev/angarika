import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { VERSION } from '@angarika/backend-core';
import { generateOpenApi } from '@angarika/backend-openapi';
import { generateTools } from '@angarika/backend-mcp';
import { generateClient } from '@angarika/backend-client';
import { createDemoApp } from '../../demo/backend/app.js';

/**
 * Playground: артефакты прекомпилируются из схемы демо тем же генератором,
 * который охраняется побайтовым гейтом. В рантайме ничего не генерируется.
 */

const toJsonSchema = (schema: unknown): Record<string, unknown> =>
  z.toJSONSchema(schema as z.ZodType);

const routes = createDemoApp().routes();
const output = fileURLToPath(new URL('../static/playground', import.meta.url));

await mkdir(output, { recursive: true });

const openapi = generateOpenApi(routes, {
  info: { title: 'Angarika demo', version: VERSION },
  toJsonSchema,
});

const tools = generateTools(routes, { toJsonSchema });

const files = generateClient(routes, { toJsonSchema });

await writeFile(join(output, 'openapi.json'), `${JSON.stringify(openapi, null, 2)}\n`);
await writeFile(join(output, 'mcp-tools.json'), `${JSON.stringify(tools, null, 2)}\n`);
await writeFile(join(output, 'client.ts'), files['client.ts'] ?? '');
await writeFile(join(output, 'errors.ts'), files['errors.ts'] ?? '');
await writeFile(join(output, 'types.ts'), files['types.ts'] ?? '');
await writeFile(join(output, 'ws.ts'), files['ws.ts'] ?? '');

console.log('playground: artifacts generated');
