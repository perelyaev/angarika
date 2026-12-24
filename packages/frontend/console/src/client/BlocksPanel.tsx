import { useCallback, useEffect, useState, type SubmitEvent, type JSX } from 'react';
import type {
  AdminBlockCatalogItem,
  AdminBlockField,
  AdminBlocksPanelDescriptor,
  AdminIssue,
} from '@angarika/admin';
import type { BlockNode, PageDocument } from '@angarika/blocks';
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
  Textarea,
} from '@angarika/ui';
import { AdminClientError, isSessionError, type AdminClient } from './api.js';
import { errorMessage, formatDateTime } from './format.js';
import { diffSections } from './diff.js';
import { RevisionDiffCard, SectionDiffList } from './RevisionDiff.js';

export interface BlocksPanelProps {
  readonly client: AdminClient;
  readonly panel: AdminBlocksPanelDescriptor;
  readonly onSessionExpired: () => void;
  /** Роль без права записи: только просмотр. */
  readonly readOnly?: boolean;
}

interface BlocksDraftState {
  readonly document: PageDocument;
  readonly version: number;
  readonly updatedAt: string | null;
  readonly updatedBy: string | null;
}

interface BlocksPublishedState {
  readonly document: PageDocument;
  readonly revisionId: number | null;
  readonly publishedAt: string | null;
  readonly publishedBy: string | null;
}

interface SiteBlocksState {
  readonly draft: BlocksDraftState;
  readonly published: BlocksPublishedState;
  readonly dirty: boolean;
}

interface BlocksRevision {
  readonly id: number;
  readonly document: PageDocument;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly comment?: string;
  readonly sourceRevisionId?: number;
  readonly isPublished: boolean;
}

interface PreviewResult {
  readonly token: string;
  readonly expiresAt: string;
}

interface MediaOption {
  readonly id: string;
  readonly url: string;
  readonly filename: string;
}

type PanelState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly content: SiteBlocksState;
      readonly working: PageDocument;
      readonly saved: PageDocument;
      readonly history: readonly BlocksRevision[];
    };

interface Notice {
  readonly variant: 'success' | 'error';
  readonly title: string;
  readonly message: string;
  readonly offerReload?: boolean;
}

const HISTORY_LIMIT = 20;

export function BlocksPanel({
  client,
  panel,
  onSessionExpired,
  readOnly = false,
}: BlocksPanelProps): JSX.Element {
  const [state, setState] = useState<PanelState>({ kind: 'loading' });
  const [busy, setBusy] = useState<'save' | 'publish' | 'preview' | 'page' | 'rollback' | null>(
    null,
  );
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const [comment, setComment] = useState('');
  const [addType, setAddType] = useState('');
  const [rollbackCandidate, setRollbackCandidate] = useState<number | null>(null);
  const [compareRevisionId, setCompareRevisionId] = useState<number | null>(null);
  const [mediaOptions, setMediaOptions] = useState<readonly MediaOption[]>([]);

  const load = useCallback(async (): Promise<void> => {
    setState({ kind: 'loading' });
    setFieldErrors({});
    setNotice(null);
    setRollbackCandidate(null);
    setCompareRevisionId(null);
    try {
      const [content, history] = await Promise.all([
        client.runCommand<SiteBlocksState>(panel.commands.read, {}),
        client.runCommand<readonly BlocksRevision[]>(panel.commands.history, {
          limit: HISTORY_LIMIT,
        }),
      ]);
      const working = cloneDocument(content.draft.document);
      setState({
        kind: 'ready',
        content,
        working,
        saved: cloneDocument(working),
        history,
      });
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setState({ kind: 'error', message: errorMessage(error) });
    }
  }, [client, onSessionExpired, panel.commands.history, panel.commands.read]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const command = panel.mediaCommand;
    if (command === undefined) return;
    const lifecycle = { cancelled: false };
    void (async () => {
      try {
        const result = await client.runCommand<{ items: readonly MediaOption[] }>(command, {
          limit: 200,
        });
        if (!lifecycle.cancelled) setMediaOptions(result.items);
      } catch {
        // Без списка медиа поле-картинка останется пустым, панель работает дальше.
      }
    })();
    return () => {
      lifecycle.cancelled = true;
    };
  }, [client, panel.mediaCommand]);

  if (state.kind === 'loading') {
    return (
      <Card>
        <CardContent className="console-inline">
          <Spinner label="Загрузка секций" />
          <span>Чтение документа и ревизий…</span>
        </CardContent>
      </Card>
    );
  }

  if (state.kind === 'error') {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Не удалось загрузить секции</CardTitle>
          <CardDescription>Команда чтения не вернула документ.</CardDescription>
        </CardHeader>
        <CardContent className="console-stack">
          <Alert variant="error">
            <AlertTitle>Ошибка чтения</AlertTitle>
            <AlertDescription>{state.message}</AlertDescription>
          </Alert>
          <Button variant="outline" onClick={() => void load()}>
            Повторить
          </Button>
        </CardContent>
      </Card>
    );
  }

  const currentState = state;
  const sections = state.working.root.children ?? [];
  const formDirty = JSON.stringify(state.working) !== JSON.stringify(state.saved);
  const working = busy !== null || readOnly;
  const addable = panel.catalog.filter((item) => item.type !== state.working.root.type);
  const addItem = addable.find((item) => item.type === addType);

  function applySaved(
    previous: PanelState,
    content: SiteBlocksState,
    history?: readonly BlocksRevision[],
  ): PanelState {
    if (previous.kind !== 'ready') return previous;
    const document = cloneDocument(content.draft.document);
    return {
      kind: 'ready',
      content,
      working: document,
      saved: cloneDocument(document),
      history: history ?? previous.history,
    };
  }

  function updateSections(updater: (sections: readonly BlockNode[]) => readonly BlockNode[]): void {
    setState((previous) => {
      if (previous.kind !== 'ready') return previous;
      const current = previous.working.root.children ?? [];
      return {
        ...previous,
        working: {
          ...previous.working,
          root: { ...previous.working.root, children: updater(current) },
        },
      };
    });
    setNotice(null);
    setFieldErrors({});
  }

  function updateNode(nodeId: string, transform: (node: BlockNode) => BlockNode): void {
    updateSections((current) =>
      current.map((node) => (node.id === nodeId ? transform(node) : node)),
    );
  }

  function handleAdd(): void {
    if (addItem === undefined) return;
    const existing = collectIds(currentState.working.root);
    const suffix = addItem.type.split('.').pop() ?? 'block';
    let number = 1;
    let id = `${suffix}-${String(number)}`;
    while (existing.has(id)) {
      number += 1;
      id = `${suffix}-${String(number)}`;
    }
    const node: BlockNode = {
      id,
      type: addItem.type,
      props: cloneRecord(addItem.defaultProps),
    };
    updateSections((current) => [...current, node]);
    setAddType('');
  }

  function handleMove(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (target < 0 || target >= sections.length) return;
    updateSections((current) => {
      const next = [...current];
      const left = next[index];
      const right = next[target];
      if (left === undefined || right === undefined) return current;
      next[index] = right;
      next[target] = left;
      return next;
    });
  }

  function handleRemove(index: number): void {
    updateSections((current) => current.filter((_node, position) => position !== index));
  }

  function handleFieldChange(nodeId: string, field: AdminBlockField, raw: string | boolean): void {
    const value = convertFieldValue(field, raw);
    updateNode(nodeId, (node) => ({
      ...node,
      props: { ...node.props, [field.name]: value },
    }));
  }

  function handleError(error: unknown): string | null {
    if (isSessionError(error)) {
      onSessionExpired();
      return null;
    }
    if (error instanceof AdminClientError) {
      setFieldErrors(issuesByField(error.issues ?? [], currentState.working));
      setNotice({
        variant: 'error',
        title: error.code === 'conflict' ? 'Конфликт версий' : 'Не удалось сохранить',
        message: error.message,
        offerReload: error.code === 'conflict',
      });
      return error.message;
    }
    const message = errorMessage(error);
    setNotice({ variant: 'error', title: 'Не удалось сохранить', message });
    return message;
  }

  async function refreshHistory(): Promise<readonly BlocksRevision[] | null> {
    try {
      return await client.runCommand<readonly BlocksRevision[]>(panel.commands.history, {
        limit: HISTORY_LIMIT,
      });
    } catch {
      return null;
    }
  }

  async function saveWorking(
    snapshot: Extract<PanelState, { readonly kind: 'ready' }>,
  ): Promise<Extract<PanelState, { readonly kind: 'ready' }> | null> {
    try {
      const content = await client.runCommand<SiteBlocksState>(panel.commands.saveDraft, {
        expectedVersion: snapshot.content.draft.version,
        document: snapshot.working,
      });
      const document = cloneDocument(content.draft.document);
      setState((previous) => applySaved(previous, content));
      return {
        ...snapshot,
        content,
        working: document,
        saved: cloneDocument(document),
      };
    } catch (error) {
      handleError(error);
      return null;
    }
  }

  async function handleSave(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy !== null || state.kind !== 'ready') return;
    const snapshot = state;
    setBusy('save');
    setNotice(null);
    setFieldErrors({});
    try {
      const content = await client.runCommand<SiteBlocksState>(panel.commands.saveDraft, {
        expectedVersion: snapshot.content.draft.version,
        document: snapshot.working,
      });
      setState((previous) => applySaved(previous, content));
      setNotice({
        variant: 'success',
        title: 'Черновик секций сохранён',
        message: `Версия черновика: ${String(content.draft.version)}. Публичная страница не изменилась.`,
      });
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  async function handlePublish(): Promise<void> {
    if (busy !== null || state.kind !== 'ready') return;
    let snapshot = state;
    setBusy('publish');
    setNotice(null);
    setFieldErrors({});
    try {
      if (JSON.stringify(snapshot.working) !== JSON.stringify(snapshot.saved)) {
        const saved = await saveWorking(snapshot);
        if (saved === null) return;
        snapshot = saved;
      }
      const content = await client.runCommand<SiteBlocksState>(panel.commands.publish, {
        expectedVersion: snapshot.content.draft.version,
        ...(comment.trim() === '' ? {} : { comment: comment.trim() }),
      });
      const history = await refreshHistory();
      setState((previous) => applySaved(previous, content, history ?? undefined));
      setComment('');
      setNotice({
        variant: 'success',
        title: 'Секции опубликованы',
        message: `Ревизия #${String(content.published.revisionId ?? '—')} теперь на публичном сайте.`,
      });
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  async function handlePreview(): Promise<void> {
    if (busy !== null || state.kind !== 'ready') return;
    if (panel.previewUrl === undefined) {
      setNotice({
        variant: 'error',
        title: 'Предпросмотр не настроен',
        message: 'В манифесте панели отсутствует previewUrl.',
      });
      return;
    }
    let snapshot = state;
    setBusy('preview');
    setNotice(null);
    setFieldErrors({});
    try {
      if (JSON.stringify(snapshot.working) !== JSON.stringify(snapshot.saved)) {
        const saved = await saveWorking(snapshot);
        if (saved === null) return;
        snapshot = saved;
      }
      const preview = await client.runCommand<PreviewResult>(panel.commands.preview, {});
      const separator = panel.previewUrl.includes('?') ? '&' : '?';
      window.open(
        `${panel.previewUrl}${separator}token=${encodeURIComponent(preview.token)}`,
        '_blank',
        'noopener,noreferrer',
      );
      setNotice({
        variant: 'success',
        title: 'Предпросмотр открыт',
        message: `Токен действует до ${formatDateTime(preview.expiresAt)}.`,
      });
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  async function handlePagePreview(): Promise<void> {
    const commandId = panel.pagePreviewCommand;
    if (busy !== null || commandId === undefined) return;
    setBusy('page');
    setNotice(null);
    try {
      const preview = await client.runCommand<{ url: string; expiresAt: string }>(commandId, {});
      window.open(preview.url, '_blank', 'noopener,noreferrer');
      setNotice({
        variant: 'success',
        title: 'Предпросмотр страницы открыт',
        message: `Текст и секции вместе; ссылка действует до ${formatDateTime(preview.expiresAt)}.`,
      });
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  async function handleRollback(): Promise<void> {
    if (busy !== null || state.kind !== 'ready' || rollbackCandidate === null) return;
    const snapshot = state;
    const revisionId = rollbackCandidate;
    setBusy('rollback');
    setNotice(null);
    setFieldErrors({});
    try {
      const content = await client.runCommand<SiteBlocksState>(panel.commands.rollback, {
        expectedVersion: snapshot.content.draft.version,
        revisionId,
        ...(comment.trim() === '' ? {} : { comment: comment.trim() }),
      });
      const history = await refreshHistory();
      setRollbackCandidate(null);
      setState((previous) => applySaved(previous, content, history ?? undefined));
      setNotice({
        variant: 'success',
        title: 'Откат опубликован',
        message: `Секции ревизии #${String(revisionId)} опубликованы как ревизия #${String(content.published.revisionId ?? '—')}.`,
      });
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="console-stack">
      {readOnly && (
        <Alert variant="info">
          <AlertTitle>Только чтение</AlertTitle>
          <AlertDescription>
            Ваша роль не позволяет менять секции. Редактор доступен владельцу и редактору.
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle>{panel.title}</CardTitle>
          <CardDescription>
            {panel.description ?? 'Состав и порядок секций. Перестановка — кнопками.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="console-content-status">
            <Badge variant={state.content.dirty ? 'warning' : 'success'}>
              {state.content.dirty ? 'Есть неопубликованные изменения' : 'Опубликовано'}
            </Badge>
            {formDirty && <Badge variant="warning">Есть несохранённые изменения</Badge>}
            <span className="console-meta">
              Черновик v{String(state.content.draft.version)} · секций: {String(sections.length)}
            </span>
            <span className="console-meta">
              Публично: ревизия #{String(state.content.published.revisionId ?? '—')} ·{' '}
              {formatDateTime(state.content.published.publishedAt)}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Секции страницы</CardTitle>
          <CardDescription>
            Простой редактор без drag-and-drop: порядок меняется кнопками «Вверх»/«Вниз».
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="console-form" onSubmit={(event) => void handleSave(event)} noValidate>
            {notice !== null && (
              <Alert variant={notice.variant}>
                <AlertTitle>{notice.title}</AlertTitle>
                <AlertDescription>{notice.message}</AlertDescription>
                {notice.offerReload === true && (
                  <div className="console-alert-actions">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void load()}
                      disabled={working}
                    >
                      Загрузить актуальные значения
                    </Button>
                  </div>
                )}
              </Alert>
            )}

            {sections.length === 0 ? (
              <Alert variant="info">
                <AlertTitle>Секций пока нет</AlertTitle>
                <AlertDescription>Добавьте блок из каталога ниже.</AlertDescription>
              </Alert>
            ) : (
              <ol className="console-block-list">
                {sections.map((node, index) => {
                  const item = panel.catalog.find((entry) => entry.type === node.type);
                  const title = item?.title ?? node.type;
                  return (
                    <li key={node.id} className="console-block-item">
                      <div className="console-block-head">
                        <div>
                          <strong>
                            {index + 1}. {title}
                          </strong>
                          <code className="console-block-id">{node.type}</code>
                        </div>
                        <div className="console-actions">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              handleMove(index, -1);
                            }}
                            disabled={working || index === 0}
                            aria-label={`Переместить ${title} вверх`}
                          >
                            Вверх
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              handleMove(index, 1);
                            }}
                            disabled={working || index === sections.length - 1}
                            aria-label={`Переместить ${title} вниз`}
                          >
                            Вниз
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              handleRemove(index);
                            }}
                            disabled={working}
                            aria-label={`Удалить ${title}`}
                          >
                            Удалить
                          </Button>
                        </div>
                      </div>
                      {item !== undefined && item.fields.length > 0 ? (
                        <div className="console-block-fields">
                          {item.fields.map((field) => (
                            <BlockField
                              key={field.name}
                              panelId={panel.id}
                              nodeId={node.id}
                              field={field}
                              value={node.props[field.name]}
                              error={fieldErrors[`${node.id}.${field.name}`]}
                              disabled={working}
                              mediaItems={mediaOptions}
                              onChange={(value) => {
                                handleFieldChange(node.id, field, value);
                              }}
                            />
                          ))}
                        </div>
                      ) : (
                        <p className="console-meta">
                          {fieldErrors[`${node.id}.__general`] ??
                            'У этого блока нет редактируемых полей здесь; его тексты задаются настройками или разделом «Лендинг».'}
                        </p>
                      )}
                      {fieldErrors[`${node.id}.__general`] !== undefined &&
                        item !== undefined &&
                        item.fields.length > 0 && (
                          <p className="console-error">{fieldErrors[`${node.id}.__general`]}</p>
                        )}
                    </li>
                  );
                })}
              </ol>
            )}

            {fieldErrors.__general !== undefined && (
              <Alert variant="error">
                <AlertTitle>Проверьте документ</AlertTitle>
                <AlertDescription>{fieldErrors.__general}</AlertDescription>
              </Alert>
            )}

            <div className="console-add-row">
              <div className="console-field">
                <Label htmlFor={`console-add-${panel.id}`}>Добавить секцию</Label>
                <select
                  id={`console-add-${panel.id}`}
                  className="console-select"
                  value={addType}
                  disabled={working}
                  onChange={(event) => {
                    setAddType(event.target.value);
                  }}
                >
                  <option value="">Выберите блок</option>
                  {addable.map((entry) => (
                    <option key={entry.type} value={entry.type}>
                      {entry.title}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={handleAdd}
                disabled={working || addItem === undefined}
              >
                Добавить в конец
              </Button>
            </div>

            <div className="console-field">
              <Label htmlFor={`console-blocks-comment-${panel.id}`}>Комментарий к ревизии</Label>
              <Input
                id={`console-blocks-comment-${panel.id}`}
                value={comment}
                maxLength={200}
                disabled={working}
                onChange={(event) => {
                  setComment(event.target.value);
                }}
                placeholder="Необязательно: что изменилось"
              />
            </div>

            <div className="console-actions">
              <Button type="submit" disabled={working || !formDirty}>
                {busy === 'save' ? 'Сохранение…' : 'Сохранить черновик'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => void handlePublish()}
                disabled={working}
              >
                {busy === 'publish' ? 'Публикация…' : 'Опубликовать'}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void handlePreview()}
                disabled={working || panel.previewUrl === undefined}
              >
                {busy === 'preview' ? 'Подготовка…' : 'Предпросмотр'}
              </Button>
              {panel.pagePreviewCommand !== undefined && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handlePagePreview()}
                  disabled={working}
                >
                  {busy === 'page' ? 'Подготовка…' : 'Страница целиком'}
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>История ревизий секций</CardTitle>
          <CardDescription>
            Откат создаёт новую ревизию из выбранной и заменяет черновик.
          </CardDescription>
        </CardHeader>
        <CardContent className="console-stack">
          {rollbackCandidate !== null && (
            <Alert variant="warning">
              <AlertTitle>Откатить секции к ревизии #{String(rollbackCandidate)}?</AlertTitle>
              <AlertDescription>
                Её документ будет опубликован как новая ревизия; черновик заменится им.
                Несохранённые правки пропадут.
              </AlertDescription>
              <div className="console-alert-actions">
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => void handleRollback()}
                  disabled={working}
                >
                  {busy === 'rollback' ? 'Откат…' : 'Подтвердить откат'}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setRollbackCandidate(null);
                  }}
                  disabled={working}
                >
                  Отмена
                </Button>
              </div>
            </Alert>
          )}

          {state.history.length === 0 ? (
            <Alert variant="info">
              <AlertTitle>Публикаций ещё не было</AlertTitle>
              <AlertDescription>
                Сохраните черновик секций и опубликуйте его — появится первая ревизия.
              </AlertDescription>
            </Alert>
          ) : (
            <ol className="console-revision-list">
              {state.history.map((revision) => (
                <li key={revision.id} className="console-revision">
                  <div className="console-revision-head">
                    <strong>Ревизия #{revision.id}</strong>
                    {revision.isPublished && <Badge variant="success">опубликована</Badge>}
                    {revision.sourceRevisionId !== undefined && (
                      <Badge variant="outline">откат из #{revision.sourceRevisionId}</Badge>
                    )}
                  </div>
                  <p className="console-meta">
                    {formatDateTime(revision.createdAt)} · {revision.createdBy}
                    {revision.comment === undefined ? '' : ` · ${revision.comment}`}
                  </p>
                  <p className="console-revision-preview">
                    {revisionSummary(revision.document, panel.catalog)}
                  </p>
                  <div className="console-actions">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setCompareRevisionId((current) =>
                          current === revision.id ? null : revision.id,
                        );
                      }}
                      disabled={working}
                      aria-expanded={compareRevisionId === revision.id}
                    >
                      {compareRevisionId === revision.id ? 'Скрыть сравнение' : 'Сравнить'}
                    </Button>
                    {!revision.isPublished && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setRollbackCandidate(revision.id);
                        }}
                        disabled={working}
                      >
                        Откатить
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}

          {compareRevisionId !== null &&
            (() => {
              const revision = state.history.find((item) => item.id === compareRevisionId);
              if (revision === undefined) return null;
              const changes = diffSections(
                state.content.published.document,
                revision.document,
                panel.catalog,
              );
              return (
                <RevisionDiffCard
                  title={`Изменения секций при откате к ревизии #${String(revision.id)}`}
                  description="Сравнение состава и полей с текущей опубликованной версией."
                  onClose={() => {
                    setCompareRevisionId(null);
                  }}
                >
                  <SectionDiffList changes={changes} />
                </RevisionDiffCard>
              );
            })()}
        </CardContent>
      </Card>
    </div>
  );
}

interface BlockFieldProps {
  readonly panelId: string;
  readonly nodeId: string;
  readonly field: AdminBlockField;
  readonly value: unknown;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly mediaItems: readonly MediaOption[];
  readonly onChange: (value: string | boolean) => void;
}

function BlockField({
  panelId,
  nodeId,
  field,
  value,
  error,
  disabled,
  mediaItems,
  onChange,
}: BlockFieldProps): JSX.Element {
  const id = `console-block-${panelId}-${nodeId}-${field.name}`;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy =
    [field.description === undefined ? '' : helpId, error === undefined ? '' : errorId]
      .filter((part) => part !== '')
      .join(' ') || undefined;
  const textValue =
    typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
  return (
    <div className="console-field">
      <Label htmlFor={id}>
        {field.label}
        {field.required === true && <span className="console-required"> *</span>}
      </Label>
      {field.kind === 'boolean' ? (
        <label className="console-checkbox" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            disabled={disabled}
            aria-describedby={describedBy}
            onChange={(event) => {
              onChange(event.target.checked);
            }}
          />
          <span>{field.label}</span>
        </label>
      ) : field.kind === 'select' ? (
        <select
          id={id}
          className="console-select"
          value={textValue}
          disabled={disabled}
          aria-describedby={describedBy}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        >
          {field.required !== true && <option value="">—</option>}
          {(field.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : field.kind === 'media' ? (
        <>
          <select
            id={id}
            className="console-select"
            value={textValue}
            disabled={disabled}
            aria-describedby={describedBy}
            onChange={(event) => {
              onChange(event.target.value);
            }}
          >
            <option value="">
              {mediaItems.length === 0 ? 'Нет изображений' : 'Выберите изображение'}
            </option>
            {textValue !== '' && !mediaItems.some((item) => item.url === textValue) && (
              <option value={textValue}>Текущее значение: {textValue}</option>
            )}
            {mediaItems.map((item) => (
              <option key={item.id} value={item.url}>
                {item.filename}
              </option>
            ))}
          </select>
          {textValue !== '' && (
            <img className="console-media-preview" src={textValue} alt="" loading="lazy" />
          )}
          {mediaItems.length === 0 && (
            <p className="console-help">Сначала загрузите изображение в разделе «Медиа».</p>
          )}
        </>
      ) : field.kind === 'textarea' ? (
        <Textarea
          id={id}
          value={textValue}
          rows={3}
          maxLength={field.maxLength}
          disabled={disabled}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={describedBy}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      ) : (
        <Input
          id={id}
          type={field.kind === 'number' ? 'number' : 'text'}
          value={textValue}
          maxLength={field.kind === 'number' ? undefined : field.maxLength}
          disabled={disabled}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={describedBy}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      )}
      {field.description !== undefined && (
        <p className="console-help" id={helpId}>
          {field.description}
        </p>
      )}
      {error !== undefined && (
        <p className="console-error" id={errorId}>
          {error}
        </p>
      )}
    </div>
  );
}

function cloneDocument(document: PageDocument): PageDocument {
  return JSON.parse(JSON.stringify(document)) as PageDocument;
}

function cloneRecord(value: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function convertFieldValue(field: AdminBlockField, raw: string | boolean): unknown {
  if (field.kind === 'boolean') return raw === true;
  if (field.kind === 'number') {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text === '') return '';
    const number = Number(text);
    return Number.isFinite(number) ? number : text;
  }
  return typeof raw === 'string' ? raw : String(raw);
}

function collectIds(node: BlockNode, target = new Set<string>()): Set<string> {
  target.add(node.id);
  for (const child of node.children ?? []) collectIds(child, target);
  for (const nodes of Object.values(node.slots ?? {})) {
    for (const child of nodes) collectIds(child, target);
  }
  return target;
}

function issuesByField(
  issues: readonly AdminIssue[],
  document: PageDocument,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of issues) {
    let nodeId: string | undefined;
    let field: string | undefined;
    const path = issue.path;
    if (path[0] === 'root') {
      if (path[1] === 'props' && typeof path[2] === 'string') {
        nodeId = document.root.id;
        field = path[2];
      } else if (
        path[1] === 'children' &&
        typeof path[2] === 'number' &&
        path[3] === 'props' &&
        typeof path[4] === 'string'
      ) {
        nodeId = document.root.children?.[path[2]]?.id;
        field = path[4];
      } else if (path[1] === 'children' && typeof path[2] === 'number') {
        nodeId = document.root.children?.[path[2]]?.id;
      }
    }
    const key =
      nodeId === undefined
        ? '__general'
        : field === undefined
          ? `${nodeId}.__general`
          : `${nodeId}.${field}`;
    if (!(key in errors)) errors[key] = issue.message;
  }
  return errors;
}

function revisionSummary(
  document: PageDocument,
  catalog: readonly AdminBlockCatalogItem[],
): string {
  const sections = document.root.children ?? [];
  if (sections.length === 0) return 'Секций нет';
  return sections
    .map((node) => catalog.find((item) => item.type === node.type)?.title ?? node.type)
    .join(' → ');
}
