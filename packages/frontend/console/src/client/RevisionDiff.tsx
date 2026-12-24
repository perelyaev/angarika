import type { JSX } from 'react';
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@angarika/ui';
import { formatValue, type FieldChange, type SectionChange } from './diff.js';

export interface FieldDiffListProps {
  readonly changes: readonly FieldChange[];
  readonly emptyMessage?: string;
}

/** Полевые изменения одной записи: подпись, было и стало. */
export function FieldDiffList({ changes, emptyMessage }: FieldDiffListProps): JSX.Element {
  if (changes.length === 0) {
    return <p className="console-meta">{emptyMessage ?? 'Отличий нет'}</p>;
  }
  return (
    <ul className="console-diff-list">
      {changes.map((change) => (
        <li key={change.name} className="console-diff-row">
          <div className="console-diff-head">
            <strong>{change.label}</strong>
            <Badge variant={change.kind === 'changed' ? 'warning' : 'outline'}>
              {CHANGE_LABELS[change.kind]}
            </Badge>
          </div>
          <div className="console-diff-values">
            <span className="console-diff-before" title={formatValue(change.before, 2000)}>
              {formatValue(change.before)}
            </span>
            <span aria-hidden="true">→</span>
            <span className="console-diff-after" title={formatValue(change.after, 2000)}>
              {formatValue(change.after)}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export interface SectionDiffListProps {
  readonly changes: readonly SectionChange[];
}

/** Изменения состава и порядка секций: что именно затронет откат. */
export function SectionDiffList({ changes }: SectionDiffListProps): JSX.Element {
  if (changes.length === 0) {
    return <p className="console-meta">Отличий нет</p>;
  }
  return (
    <ul className="console-diff-list">
      {changes.map((change) => (
        <li key={change.nodeId} className="console-diff-row">
          <div className="console-diff-head">
            <strong>{change.title}</strong>
            <Badge variant={change.kind === 'removed' ? 'warning' : 'outline'}>
              {CHANGE_LABELS[change.kind]}
            </Badge>
            {change.moved !== undefined && (
              <span className="console-meta">
                позиция {change.moved.from} → {change.moved.to}
              </span>
            )}
            <code className="console-block-id">{change.nodeId}</code>
          </div>
          {change.fields.length > 0 && <FieldDiffList changes={change.fields} />}
        </li>
      ))}
    </ul>
  );
}

export interface RevisionDiffCardProps {
  readonly title: string;
  readonly description: string;
  readonly children: JSX.Element;
  readonly onClose: () => void;
}

/** Карточка «что изменится» с закрытием: живёт внутри панели, не модалка. */
export function RevisionDiffCard({
  title,
  description,
  children,
  onClose,
}: RevisionDiffCardProps): JSX.Element {
  return (
    <Card className="console-diff-card">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="console-stack">
        {children}
        <div>
          <button
            type="button"
            className="ui-button ui-button--ghost ui-button--sm"
            onClick={onClose}
          >
            Скрыть сравнение
          </button>
        </div>
      </CardContent>
    </Card>
  );
}

const CHANGE_LABELS: Readonly<Record<FieldChange['kind'] | 'moved', string>> = {
  added: 'добавлено',
  removed: 'удалено',
  changed: 'изменено',
  moved: 'переставлено',
};
