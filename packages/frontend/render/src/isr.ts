export interface IsrInvalidator {
  invalidatePath(path: string, type: 'page' | 'layout'): void;
  invalidateTag(tag: string): void;
}

const stores = new Set<IsrInvalidator>();

export function registerIsr(store: IsrInvalidator): void {
  stores.add(store);
}

function normalizePath(value: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError('revalidatePath: path не должен быть пустым');
  }
  const url = new URL(value, 'http://localhost');
  if (url.origin !== 'http://localhost' || url.pathname === '') {
    throw new TypeError('revalidatePath: path должен быть путём приложения');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new TypeError('revalidatePath: path не должен содержать query/hash');
  }
  return url.pathname.replace(/\/+$/u, '') || '/';
}

/** Инвалидирует ISR-записи всех handler-ов в процессе. */
export function revalidatePath(path: string, type: 'page' | 'layout' = 'page'): void {
  const kind: string = type;
  if (kind !== 'page' && kind !== 'layout') {
    throw new TypeError('revalidatePath: type должен быть page или layout');
  }
  const normalized = normalizePath(path);
  for (const store of stores) store.invalidatePath(normalized, kind);
}

export function revalidateTag(tag: string): void {
  if (typeof tag !== 'string' || tag.trim() === '') {
    throw new TypeError('revalidateTag: tag не должен быть пустым');
  }
  for (const store of stores) store.invalidateTag(tag);
}
