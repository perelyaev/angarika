import type { AdminBlockCatalogItem } from '@angarika/admin';
import type { BlockNode, PageDocument } from '@angarika/blocks';

export type ChangeKind = 'added' | 'removed' | 'changed' | 'moved';

export interface FieldChange {
  readonly name: string;
  readonly label: string;
  readonly kind: Exclude<ChangeKind, 'moved'>;
  readonly before: unknown;
  readonly after: unknown;
}

export interface SectionChange {
  readonly nodeId: string;
  readonly title: string;
  readonly kind: ChangeKind;
  readonly fields: readonly FieldChange[];
  readonly moved?: { readonly from: number; readonly to: number };
}

export interface FieldLabel {
  readonly name: string;
  readonly label: string;
}

/**
 * Полевые различия двух JSON-объектов. Сравнение по значениям, а не по ссылкам:
 * порядок ключей не важен, `undefined` отличается от отсутствия, но не от `null`.
 */
export function diffFields(
  before: object,
  after: object,
  labels: readonly FieldLabel[],
): readonly FieldChange[] {
  const beforeRecord = before as Readonly<Record<string, unknown>>;
  const afterRecord = after as Readonly<Record<string, unknown>>;
  const labelOf = new Map(labels.map((field) => [field.name, field.label]));
  const names = new Set([...Object.keys(beforeRecord), ...Object.keys(afterRecord)]);
  const changes: FieldChange[] = [];
  for (const name of [...names].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))) {
    const hasBefore = Object.hasOwn(beforeRecord, name);
    const hasAfter = Object.hasOwn(afterRecord, name);
    const beforeValue = beforeRecord[name];
    const afterValue = afterRecord[name];
    const label = labelOf.get(name) ?? name;
    if (hasBefore && !hasAfter) {
      changes.push({ name, label, kind: 'removed', before: beforeValue, after: undefined });
      continue;
    }
    if (!hasBefore && hasAfter) {
      changes.push({ name, label, kind: 'added', before: undefined, after: afterValue });
      continue;
    }
    if (!sameValue(beforeValue, afterValue)) {
      changes.push({ name, label, kind: 'changed', before: beforeValue, after: afterValue });
    }
  }
  return changes;
}

/**
 * Различия документов секций: добавленные, удалённые, изменённые и
 * переставленные блоки. Порядок — как в целевом документе, удалённые в конце.
 */
export function diffSections(
  before: PageDocument,
  after: PageDocument,
  catalog: readonly AdminBlockCatalogItem[],
): readonly SectionChange[] {
  const definition = new Map(catalog.map((item) => [item.type, item]));
  const titleOf = (type: string): string => definition.get(type)?.title ?? type;
  const beforeChildren: readonly BlockNode[] = before.root.children ?? [];
  const afterChildren: readonly BlockNode[] = after.root.children ?? [];
  const beforeIndex = new Map(beforeChildren.map((node, index) => [node.id, index]));
  const afterIds = new Set(afterChildren.map((node) => node.id));
  const changes: SectionChange[] = [];

  afterChildren.forEach((node, index) => {
    const previousIndex = beforeIndex.get(node.id);
    if (previousIndex === undefined) {
      changes.push({ nodeId: node.id, title: titleOf(node.type), kind: 'added', fields: [] });
      return;
    }
    const previous = beforeChildren[previousIndex];
    if (previous === undefined) return;
    const fields = diffFields(previous.props, node.props, definition.get(node.type)?.fields ?? []);
    const moved = previousIndex === index ? undefined : { from: previousIndex + 1, to: index + 1 };
    if (fields.length > 0 || previous.type !== node.type) {
      changes.push({
        nodeId: node.id,
        title: titleOf(node.type),
        kind: 'changed',
        fields,
        ...(moved === undefined ? {} : { moved }),
      });
      return;
    }
    if (moved !== undefined) {
      changes.push({
        nodeId: node.id,
        title: titleOf(node.type),
        kind: 'moved',
        fields: [],
        moved,
      });
    }
  });

  beforeChildren.forEach((node) => {
    if (afterIds.has(node.id)) return;
    changes.push({ nodeId: node.id, title: titleOf(node.type), kind: 'removed', fields: [] });
  });

  return changes;
}

/** Короткое представление значения для diff-таблицы; длинные строки обрезаются. */
export function formatValue(value: unknown, limit = 160): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'string') return truncate(value, limit);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (typeof value === 'symbol') return value.toString();
  if (typeof value === 'function') return '[функция]';
  try {
    const json: unknown = JSON.stringify(value);
    return typeof json === 'string' ? truncate(json, limit) : '[не сериализуется]';
  } catch {
    return '[не сериализуется]';
  }
}

function truncate(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, Math.max(0, limit - 1))}…`;
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== typeof right) return false;
  if (typeof left !== 'object' || left === null || right === null) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}
