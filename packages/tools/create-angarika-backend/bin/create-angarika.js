#!/usr/bin/env node
/**
 * create-angarika — каркас приложения из шаблона.
 *
 * Собирается из того же набора решений, что scaffold пакета: package.json,
 * tsconfig, src. Zero-dep: только node:fs.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'template');

/**
 * Пары «файл шаблона → файл проекта». Точка в имени только у gitignore:
 * npm не кладёт `.gitignore` в tarball, поэтому он хранится как `gitignore`
 * и разворачивается в `.gitignore` уже в проекте.
 */
const FILES = [
  ['package.json', 'package.json'],
  ['tsconfig.json', 'tsconfig.json'],
  ['tsconfig.build.json', 'tsconfig.build.json'],
  ['angarika.config.ts', 'angarika.config.ts'],
  ['README.md', 'README.md'],
  ['AGENTS.md', 'AGENTS.md'],
  ['gitignore', '.gitignore'],
  ['src/app.ts', 'src/app.ts'],
  ['src/server.ts', 'src/server.ts'],
  ['src/app.test.ts', 'src/app.test.ts'],
];

export async function createProject(name, targetDirectory) {
  if (name === undefined || name === '') {
    throw new Error('usage: create-angarika <name>');
  }

  const packageName = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/gu, '-')
    .replace(/^-+|-+$/gu, '');

  if (packageName === '') {
    throw new Error(`create-angarika: недопустимое имя проекта: ${name}`);
  }

  const target = resolve(targetDirectory ?? packageName);
  const version = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8'),
  ).version;
  await mkdir(join(target, 'src'), { recursive: true });

  for (const [from, to] of FILES) {
    const source = await readFile(join(TEMPLATE, from), 'utf8');
    const content = source
      .replaceAll('{{name}}', packageName)
      .replaceAll('{{version}}', String(version));
    await writeFile(join(target, to), content);
  }

  return { packageName, target };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const name = process.argv[2];

  try {
    const result = await createProject(name);
    console.log(`create-angarika: ${result.packageName} → ${result.target}`);
    console.log('next: cd ' + result.packageName + ' && npm install && npm run dev');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
