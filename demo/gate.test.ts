import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { generateClient } from '@angarika/client-generator';
import { createDemoApp } from './backend/app.js';

const directory = fileURLToPath(new URL('./frontend/api/generated', import.meta.url));
const root = fileURLToPath(new URL('..', import.meta.url));

describe('побайтовый гейт артефактов', () => {
  it('закоммиченные файлы воспроизводятся из IR демо-приложения', async () => {
    const files = generateClient(createDemoApp().routes(), {
      toJsonSchema: (schema) => z.toJSONSchema(schema as unknown as z.ZodType),
    });

    const generated = Object.keys(files).sort();
    const committed = (await readdir(directory)).sort();

    expect(committed).toEqual(generated);

    for (const name of generated) {
      const content = files[name] ?? '';
      expect(await readFile(join(directory, name), 'utf8'), name).toBe(content);
    }
  });

  it('llms.txt воспроизводится и не протухает', () => {
    execFileSync(process.execPath, [join(root, 'scripts', 'llms-txt.mjs')], {
      cwd: root,
      stdio: 'ignore',
    });

    const diff = execFileSync('git', ['diff', '--name-only', '--', 'llms.txt'], {
      cwd: root,
      encoding: 'utf8',
    }).trim();

    expect(diff).toBe('');
  });
});
