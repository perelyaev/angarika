import { PageBuildError } from './errors.js';
import type { PageDataContext, PageMetadata, PageModule } from './types.js';

/** Валидирует и нормализует `metadata`/`generateMetadata`. */
export function normalizeMetadata(value: unknown): PageMetadata {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PageBuildError('metadata должна быть объектом');
  }
  const source = value as Record<string, unknown>;
  const metadata: { title?: string; description?: string; robots?: string } = {};
  for (const key of ['title', 'description', 'robots'] as const) {
    const item = source[key];
    if (item === undefined) continue;
    if (typeof item !== 'string') {
      throw new PageBuildError(`metadata.${key} должен быть строкой`);
    }
    if (item.trim() !== '') metadata[key] = item;
  }
  return metadata;
}

/** Позднее значение перекрывает раннее (root layout → leaf → page). */
export function mergeMetadata(...values: readonly (PageMetadata | undefined)[]): PageMetadata {
  const result: { title?: string; description?: string; robots?: string } = {};
  for (const value of values) {
    if (value === undefined) continue;
    if (value.title !== undefined) result.title = value.title;
    if (value.description !== undefined) result.description = value.description;
    if (value.robots !== undefined) result.robots = value.robots;
  }
  return result;
}

export async function resolveMetadata(
  module: PageModule,
  context: PageDataContext,
  timeoutMs: number,
): Promise<PageMetadata> {
  if (module.generateMetadata === undefined) return normalizeMetadata(module.metadata);

  const pending = Promise.resolve().then(() => module.generateMetadata?.(context));
  pending.catch(() => undefined);

  if (timeoutMs === Infinity) return normalizeMetadata(await pending);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new PageBuildError(`generateMetadata() не завершилась за ${String(timeoutMs)} мс`));
    }, timeoutMs);
  });

  const value = await Promise.race([pending, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
  return normalizeMetadata(value);
}
