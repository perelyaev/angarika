import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Тонкий writer: пишет результат чистой генерации в каталог потребителя.
 * Сам генератор не знает про файловую систему — гейт и тесты работают в памяти.
 */
export async function writeClient(files: Record<string, string>, directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });

  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(directory, name), content.endsWith('\n') ? content : `${content}\n`);
  }
}
