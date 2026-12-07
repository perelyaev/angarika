import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { generateClient, writeClient } from '@angarika/client-generator';
import { createDemoApp } from './backend/app.js';

const files = generateClient(createDemoApp().routes(), {
  toJsonSchema: (schema) => z.toJSONSchema(schema as unknown as z.ZodType),
});

await writeClient(files, fileURLToPath(new URL('./frontend/api/generated', import.meta.url)));

console.log(`generated: ${String(Object.keys(files).length)} files`);
