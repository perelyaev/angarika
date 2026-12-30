import { useCallback, useEffect, useState, type SubmitEvent, type JSX } from 'react';
import type {
  AdminBadgeTone,
  AdminResourceField,
  AdminResourceFilter,
  AdminResourceListQuery,
  AdminResourcePanelDescriptor,
  AdminResourceRecord,
} from '@angarika/admin';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Spinner,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@angarika/ui';
import type { AdminClient } from './api.js';
import { isSessionError } from './api.js';
import { errorMessage, formatDateTime } from './format.js';

export interface ResourcePanelProps {
  readonly client: AdminClient;
  readonly panel: AdminResourcePanelDescriptor;
  readonly onSessionExpired: () => void;
}

type ListState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly items: readonly AdminResourceRecord[];
      readonly nextCursor: string | undefined;
    };

const PAGE_LIMIT = 25;

export function ResourcePanel({
  client,
  panel,
  onSessionExpired,
}: ResourcePanelProps): JSX.Element {
  const [state, setState] = useState<ListState>({ kind: 'loading' });
  const [draftFilters, setDraftFilters] = useState<Readonly<Record<string, string>>>({});
  const [appliedFilters, setAppliedFilters] = useState<Readonly<Record<string, string>>>({});
  const [cursorStack, setCursorStack] = useState<readonly (string | undefined)[]>([undefined]);
  const [reloadToken, setReloadToken] = useState(0);
  const [busy, setBusy] = useState<'export' | 'prune' | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [pruneDays, setPruneDays] = useState('90');
  const cursor = cursorStack[cursorStack.length - 1];

  const load = useCallback(async (): Promise<void> => {
    setState({ kind: 'loading' });
    const filters = cleanFilters(appliedFilters);
    const query: AdminResourceListQuery = {
      limit: PAGE_LIMIT,
      ...(cursor === undefined ? {} : { cursor }),
      ...(Object.keys(filters).length === 0 ? {} : { filters }),
    };
    try {
      const page = await client.listResource(panel.resource, query);
      setState({
        kind: 'ready',
        items: page.items,
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setState({ kind: 'error', message: errorMessage(error) });
    }
  }, [appliedFilters, client, cursor, onSessionExpired, panel.resource, reloadToken]);

  useEffect(() => {
    void load();
  }, [load]);

  function handleFilterChange(name: string, value: string): void {
    setDraftFilters((previous) => ({ ...previous, [name]: value }));
  }

  function handleApply(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    setAppliedFilters(cleanFilters(draftFilters));
    setCursorStack([undefined]);
    setReloadToken((value) => value + 1);
  }

  function handleReset(): void {
    setDraftFilters({});
    setAppliedFilters({});
    setCursorStack([undefined]);
    setReloadToken((value) => value + 1);
  }

  function handleNext(): void {
    if (state.kind !== 'ready' || state.nextCursor === undefined) return;
    const nextCursor = state.nextCursor;
    setCursorStack((previous) => [...previous, nextCursor]);
  }

  function handlePrevious(): void {
    setCursorStack((previous) => (previous.length > 1 ? previous.slice(0, -1) : previous));
  }

  async function handleExport(): Promise<void> {
    const command = panel.exportCommand;
    if (command === undefined || busy !== null) return;
    setBusy('export');
    setActionNotice(null);
    try {
      const page = await client.runCommand<{ readonly items: readonly unknown[] }>(command, {
        limit: 5000,
        ...cleanFilters(appliedFilters),
      });
      const blob = new Blob([JSON.stringify(page.items, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${panel.resource}-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setActionNotice(`Выгружено записей: ${String(page.items.length)}`);
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setActionNotice(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function handlePrune(): Promise<void> {
    const command = panel.pruneCommand;
    if (command === undefined || busy !== null) return;
    const days = Number(pruneDays);
    if (!Number.isInteger(days) || days < 1) {
      setActionNotice('Укажите целое число дней больше нуля');
      return;
    }
    setBusy('prune');
    setActionNotice(null);
    try {
      const result = await client.runCommand<{ readonly removed: number }>(command, {
        olderThanDays: days,
      });
      setActionNotice(`Удалено записей: ${String(result.removed)}`);
      setCursorStack([undefined]);
      setReloadToken((value) => value + 1);
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setActionNotice(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  const loading = state.kind === 'loading';

  return (
    <Card>
      <CardHeader className="console-card-header-row">
        <div>
          <CardTitle>Список записей</CardTitle>
          <CardDescription>
            {panel.description ?? 'Данные отдаёт объявленный AdminResource: только публичные поля.'}
          </CardDescription>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => {
            setReloadToken((value) => value + 1);
          }}
        >
          {loading ? 'Обновление…' : 'Обновить'}
        </Button>
      </CardHeader>
      <CardContent className="console-stack">
        {panel.filters.length > 0 && (
          <form className="console-filters" onSubmit={handleApply}>
            <div className="console-filters-grid">
              {panel.filters.map((filter) => (
                <FilterField
                  key={filter.name}
                  filter={filter}
                  value={draftFilters[filter.name] ?? ''}
                  onChange={(value) => {
                    handleFilterChange(filter.name, value);
                  }}
                />
              ))}
            </div>
            <div className="console-actions">
              <Button type="submit" size="sm">
                Применить
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={handleReset}>
                Сбросить
              </Button>
            </div>
          </form>
        )}

        {state.kind === 'loading' && (
          <div className="console-inline">
            <Spinner label="Загрузка списка" />
            <span>Загрузка записей…</span>
          </div>
        )}

        {state.kind === 'error' && (
          <>
            <Alert variant="error">
              <AlertTitle>Не удалось загрузить список</AlertTitle>
              <AlertDescription>{state.message}</AlertDescription>
            </Alert>
            <div>
              <Button
                variant="outline"
                onClick={() => {
                  setReloadToken((value) => value + 1);
                }}
              >
                Повторить
              </Button>
            </div>
          </>
        )}

        {state.kind === 'ready' && state.items.length === 0 && (
          <Alert variant="info">
            <AlertTitle>Записей нет</AlertTitle>
            <AlertDescription>Попробуйте изменить фильтры или обновить список.</AlertDescription>
          </Alert>
        )}

        {state.kind === 'ready' && state.items.length > 0 && (
          <div className="console-table-wrap" role="region" aria-label={panel.title} tabIndex={0}>
            <Table>
              <TableCaption className="console-sr-only">{panel.title}</TableCaption>
              <TableHeader>
                <TableRow>
                  {panel.fields.map((field) => (
                    <TableHead key={field.name} title={field.description}>
                      {field.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {state.items.map((item, rowIndex) => {
                  const id = item.id;
                  const rowKey =
                    typeof id === 'string' || typeof id === 'number'
                      ? String(id)
                      : String(rowIndex);
                  return (
                    <TableRow key={rowKey}>
                      {panel.fields.map((field) => (
                        <TableCell key={field.name}>
                          <AdminCell field={field} value={item[field.name]} />
                        </TableCell>
                      ))}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}

        <div className="console-pagination">
          <span className="console-meta">
            Страница {cursorStack.length}
            {state.kind === 'ready' ? ` · записей: ${String(state.items.length)}` : ''}
          </span>
          <div className="console-actions">
            <Button
              variant="outline"
              size="sm"
              onClick={handlePrevious}
              disabled={cursorStack.length <= 1 || loading}
            >
              Назад
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleNext}
              disabled={state.kind !== 'ready' || state.nextCursor === undefined}
            >
              Вперёд
            </Button>
          </div>
        </div>

        {(panel.exportCommand !== undefined || panel.pruneCommand !== undefined) && (
          <div className="console-resource-tools">
            {panel.exportCommand !== undefined && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleExport()}
                disabled={busy !== null}
              >
                {busy === 'export' ? 'Выгрузка…' : 'Скачать JSON'}
              </Button>
            )}
            {panel.pruneCommand !== undefined && (
              <div className="console-inline">
                <Input
                  aria-label="Удалить записи старше, дней"
                  inputMode="numeric"
                  value={pruneDays}
                  disabled={busy !== null}
                  onChange={(event) => {
                    setPruneDays(event.target.value);
                  }}
                />
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => void handlePrune()}
                  disabled={busy !== null}
                >
                  {busy === 'prune' ? 'Очистка…' : 'Удалить старые'}
                </Button>
              </div>
            )}
            {actionNotice !== null && <span className="console-meta">{actionNotice}</span>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface FilterFieldProps {
  readonly filter: AdminResourceFilter;
  readonly value: string;
  readonly onChange: (value: string) => void;
}

function FilterField({ filter, value, onChange }: FilterFieldProps): JSX.Element {
  const id = `console-filter-${filter.name}`;
  return (
    <div className="console-field">
      <Label htmlFor={id}>{filter.label}</Label>
      {filter.type === 'select' ? (
        <select
          id={id}
          className="console-select"
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        >
          <option value="">Все</option>
          {(filter.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : (
        <Input
          id={id}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          placeholder="Точное значение"
        />
      )}
    </div>
  );
}

function AdminCell({
  field,
  value,
}: {
  readonly field: AdminResourceField;
  readonly value: unknown;
}): JSX.Element {
  if (field.type === 'datetime') {
    return (
      <time dateTime={typeof value === 'string' ? value : undefined}>
        {formatDateTime(typeof value === 'string' ? value : null)}
      </time>
    );
  }
  if (field.type === 'badge') {
    const raw = badgeKey(value);
    const tone = field.tones?.[raw];
    return (
      <Badge
        variant={badgeVariant(tone)}
        className={tone === 'danger' ? 'console-badge--danger' : undefined}
      >
        {field.valueLabels?.[raw] ?? raw}
      </Badge>
    );
  }
  if (field.type === 'boolean') {
    return <span>{value === true ? 'да' : value === false ? 'нет' : '—'}</span>;
  }
  if (field.type === 'code' || field.type === 'json') {
    return (
      <code
        className={
          field.type === 'json' ? 'console-cell-code console-cell-json' : 'console-cell-code'
        }
      >
        {displayText(value)}
      </code>
    );
  }
  if (field.type === 'number') {
    return (
      <span className="console-cell-number">
        {typeof value === 'number' ? String(value) : displayText(value)}
      </span>
    );
  }
  return <span>{displayText(value)}</span>;
}

function badgeVariant(
  tone: AdminBadgeTone | undefined,
): 'default' | 'secondary' | 'outline' | 'success' | 'warning' {
  switch (tone) {
    case 'default':
      return 'default';
    case 'secondary':
      return 'secondary';
    case 'outline':
      return 'outline';
    case 'success':
      return 'success';
    case 'warning':
    case 'danger':
      return 'warning';
    default:
      return 'secondary';
  }
}

function badgeKey(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '—';
}

function displayText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    const serialized: unknown = JSON.stringify(value);
    return typeof serialized === 'string' ? serialized : '—';
  } catch {
    return '—';
  }
}

function cleanFilters(filters: Readonly<Record<string, string>>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, raw] of Object.entries(filters)) {
    const value = raw.trim();
    if (value !== '') cleaned[key] = value;
  }
  return cleaned;
}
