import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Временный каталог внутри пакета: собранные fixture-модули должны находить
 * `react`/`@angarika/core` через node_modules пакета, поэтому os.tmpdir() не
 * подходит (там резолв уйдёт в корень диска).
 */
export async function createTempProject(prefix = 'render-react-'): Promise<string> {
  const base = join(process.cwd(), '.tmp-tests');
  await mkdir(base, { recursive: true });

  return mkdtemp(join(base, prefix));
}

export async function writeFileTree(
  root: string,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const path = join(root, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, 'utf8');
  }
}

export async function cleanupTempProject(root: string): Promise<void> {
  // Windows: watcher/сборка может ещё дописывать файл в момент rm.
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(root, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (attempt >= 5 || (code !== 'ENOTEMPTY' && code !== 'EBUSY')) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}
