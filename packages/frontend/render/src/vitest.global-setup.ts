import { rm } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Убирает временные проекты тестов после прогона: иначе `.tmp-tests`
 * накапливается в рабочем дереве после падений и watch-прогонов.
 */
export default function setup(): () => Promise<void> {
  const directory = join(process.cwd(), '.tmp-tests');

  return async () => {
    await rm(directory, { recursive: true, force: true });
  };
}
