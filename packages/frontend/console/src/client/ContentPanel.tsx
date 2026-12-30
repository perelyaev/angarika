import { useCallback, useEffect, useState, type SubmitEvent, type JSX } from 'react';
import type { AdminContentField, AdminContentPanelDescriptor, AdminIssue } from '@angarika/admin';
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
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from '@angarika/ui';
import { AdminClientError, isSessionError, type AdminClient } from './api.js';
import { errorMessage, formatDateTime } from './format.js';
import { diffFields } from './diff.js';
import { FieldDiffList, RevisionDiffCard } from './RevisionDiff.js';

export interface ContentPanelProps {
  readonly client: AdminClient;
  readonly panel: AdminContentPanelDescriptor;
  readonly onSessionExpired: () => void;
  /** Роль без права записи: только просмотр. */
  readonly readOnly?: boolean;
}

interface ContentDraftState {
  readonly values: Readonly<Record<string, string>>;
  readonly version: number;
  readonly updatedAt: string | null;
  readonly updatedBy: string | null;
}

interface ContentPublishedState {
  readonly values: Readonly<Record<string, string>>;
  readonly revisionId: number | null;
  readonly publishedAt: string | null;
  readonly publishedBy: string | null;
}

interface SiteContentState {
  readonly draft: ContentDraftState;
  readonly published: ContentPublishedState;
  readonly scheduled: {
    readonly revisionId: number;
    readonly publishAt: string;
    readonly createdBy: string;
  } | null;
  readonly dirty: boolean;
}

interface ContentRevision {
  readonly id: number;
  readonly values: Readonly<Record<string, string>>;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly comment?: string;
  readonly sourceRevisionId?: number;
  readonly isPublished: boolean;
  readonly isScheduled: boolean;
}

interface PreviewResult {
  readonly token: string;
  readonly expiresAt: string;
}

interface PagePublication {
  readonly id: number;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly note?: string;
  readonly contentRevisionId: number;
  readonly blocksRevisionId: number;
}

type PageListState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly items: readonly PagePublication[] };

type PanelState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly content: SiteContentState;
      readonly form: Readonly<Record<string, string>>;
      readonly savedForm: Readonly<Record<string, string>>;
      readonly history: readonly ContentRevision[];
    };

interface Notice {
  readonly variant: 'success' | 'error';
  readonly title: string;
  readonly message: string;
  readonly offerReload?: boolean;
}

const HISTORY_LIMIT = 20;
const PAGE_HISTORY_LIMIT = 10;

export function ContentPanel({
  client,
  panel,
  onSessionExpired,
  readOnly = false,
}: ContentPanelProps): JSX.Element {
  const [state, setState] = useState<PanelState>({ kind: 'loading' });
  const [busy, setBusy] = useState<
    | 'save'
    | 'publish'
    | 'preview'
    | 'page'
    | 'rollback'
    | 'cancel'
    | 'pagePublish'
    | 'pageList'
    | 'pageRollback'
    | null
  >(null);
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const [comment, setComment] = useState('');
  const [publishAt, setPublishAt] = useState('');
  const [rollbackCandidate, setRollbackCandidate] = useState<number | null>(null);
  const [compareRevisionId, setCompareRevisionId] = useState<number | null>(null);
  const [pageState, setPageState] = useState<PageListState>({ kind: 'idle' });
  const [pageRollback, setPageRollback] = useState<number | null>(null);
  const pageListCommand = panel.page?.list;

  const load = useCallback(async (): Promise<void> => {
    setState({ kind: 'loading' });
    setFieldErrors({});
    setNotice(null);
    setRollbackCandidate(null);
    setCompareRevisionId(null);
    setPageRollback(null);
    try {
      const [content, history] = await Promise.all([
        client.runCommand<SiteContentState>(panel.commands.read, {}),
        client.runCommand<readonly ContentRevision[]>(panel.commands.history, {
          limit: HISTORY_LIMIT,
        }),
      ]);
      const form = formFromValues(panel.fields, content.draft.values);
      setState({
        kind: 'ready',
        content,
        form,
        savedForm: form,
        history,
      });
      if (pageListCommand !== undefined) {
        try {
          const items = await client.runCommand<readonly PagePublication[]>(pageListCommand, {
            limit: PAGE_HISTORY_LIMIT,
          });
          setPageState({ kind: 'ready', items });
        } catch {
          setPageState({
            kind: 'error',
            message: 'История публикаций страницы недоступна.',
          });
        }
      }
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setState({ kind: 'error', message: errorMessage(error) });
    }
  }, [
    client,
    onSessionExpired,
    pageListCommand,
    panel.commands.history,
    panel.commands.read,
    panel.fields,
  ]);

  useEffect(() => {
    void load();
  }, [load]);

  if (state.kind === 'loading') {
    return (
      <Card>
        <CardContent className="console-inline">
          <Spinner label="Загрузка контента" />
          <span>Чтение черновика и ревизий…</span>
        </CardContent>
      </Card>
    );
  }

  if (state.kind === 'error') {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Не удалось загрузить контент</CardTitle>
          <CardDescription>Команда чтения не вернула данные.</CardDescription>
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

  const formDirty = JSON.stringify(state.form) !== JSON.stringify(state.savedForm);
  const working = busy !== null || readOnly;

  function updateField(key: string, value: string): void {
    setState((previous) =>
      previous.kind === 'ready'
        ? { ...previous, form: { ...previous.form, [key]: value } }
        : previous,
    );
    setFieldErrors((previous) => {
      if (!(key in previous)) return previous;
      const next: Record<string, string> = {};
      for (const [errorKey, message] of Object.entries(previous)) {
        if (errorKey !== key) next[errorKey] = message;
      }
      return next;
    });
    setNotice(null);
  }

  function applySavedState(
    previous: PanelState,
    content: SiteContentState,
    history?: readonly ContentRevision[],
  ): PanelState {
    if (previous.kind !== 'ready') return previous;
    const form = formFromValues(panel.fields, content.draft.values);
    return {
      kind: 'ready',
      content,
      form,
      savedForm: form,
      history: history ?? previous.history,
    };
  }

  async function refreshHistory(): Promise<readonly ContentRevision[] | null> {
    try {
      return await client.runCommand<readonly ContentRevision[]>(panel.commands.history, {
        limit: HISTORY_LIMIT,
      });
    } catch {
      return null;
    }
  }

  function handleError(error: unknown): string | null {
    if (isSessionError(error)) {
      onSessionExpired();
      return null;
    }
    if (error instanceof AdminClientError) {
      setFieldErrors(issuesByField(error.issues ?? []));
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

  async function saveDraftFromForm(
    snapshot: Extract<PanelState, { readonly kind: 'ready' }>,
  ): Promise<Extract<PanelState, { readonly kind: 'ready' }> | null> {
    try {
      const content = await client.runCommand<SiteContentState>(panel.commands.saveDraft, {
        expectedVersion: snapshot.content.draft.version,
        values: snapshot.form,
      });
      const form = formFromValues(panel.fields, content.draft.values);
      setState((previous) => applySavedState(previous, content));
      return { ...snapshot, content, form, savedForm: form };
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
      const content = await client.runCommand<SiteContentState>(panel.commands.saveDraft, {
        expectedVersion: snapshot.content.draft.version,
        values: snapshot.form,
      });
      setState((previous) => applySavedState(previous, content));
      setNotice({
        variant: 'success',
        title: 'Черновик сохранён',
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
      if (JSON.stringify(snapshot.form) !== JSON.stringify(snapshot.savedForm)) {
        const saved = await saveDraftFromForm(snapshot);
        if (saved === null) return;
        snapshot = saved;
      }
      const content = await client.runCommand<SiteContentState>(panel.commands.publish, {
        expectedVersion: snapshot.content.draft.version,
        ...(comment.trim() === '' ? {} : { comment: comment.trim() }),
        ...(publishAt === '' ? {} : { publishAt: toIsoDate(publishAt) }),
      });
      const history = await refreshHistory();
      setState((previous) => applySavedState(previous, content, history ?? undefined));
      setComment('');
      setPublishAt('');
      setNotice({
        variant: 'success',
        title: content.scheduled === null ? 'Опубликовано' : 'Запланировано',
        message:
          content.scheduled === null
            ? `Ревизия #${String(content.published.revisionId ?? '—')} теперь на публичном сайте.`
            : `Ревизия #${String(content.scheduled.revisionId)} выйдет на сайте ${formatDateTime(content.scheduled.publishAt)}. До этого публичная страница не меняется.`,
      });
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  async function handleCancelSchedule(): Promise<void> {
    const command = panel.commands.cancelSchedule;
    if (busy !== null || state.kind !== 'ready' || command === undefined) return;
    setBusy('cancel');
    setNotice(null);
    try {
      const content = await client.runCommand<SiteContentState>(command, {});
      const history = await refreshHistory();
      setState((previous) => applySavedState(previous, content, history ?? undefined));
      setNotice({
        variant: 'success',
        title: 'Расписание отменено',
        message: 'Запланированная ревизия осталась в истории, но на сайт не выйдет.',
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
      if (JSON.stringify(snapshot.form) !== JSON.stringify(snapshot.savedForm)) {
        const saved = await saveDraftFromForm(snapshot);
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
    setFieldErrors({});
    try {
      if (
        state.kind === 'ready' &&
        JSON.stringify(state.form) !== JSON.stringify(state.savedForm)
      ) {
        const saved = await saveDraftFromForm(state);
        if (saved === null) return;
      }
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

  async function refreshPageList(): Promise<void> {
    const command = panel.page?.list;
    if (command === undefined) return;
    setBusy('pageList');
    try {
      const items = await client.runCommand<readonly PagePublication[]>(command, {
        limit: PAGE_HISTORY_LIMIT,
      });
      setPageState({ kind: 'ready', items });
    } catch (error) {
      setPageState({ kind: 'error', message: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  }

  async function handlePagePublish(): Promise<void> {
    const page = panel.page;
    if (busy !== null || page === undefined || state.kind !== 'ready') return;
    setBusy('pagePublish');
    setNotice(null);
    setFieldErrors({});
    try {
      if (JSON.stringify(state.form) !== JSON.stringify(state.savedForm)) {
        const saved = await saveDraftFromForm(state);
        if (saved === null) return;
      }
      const note = comment.trim();
      const result = await client.runCommand<{ readonly publication: PagePublication }>(
        page.publish,
        note === '' ? {} : { note },
      );
      await refreshPageList();
      const history = await refreshHistory();
      if (history !== null) {
        setState((previous) => (previous.kind === 'ready' ? { ...previous, history } : previous));
      }
      setNotice({
        variant: 'success',
        title: 'Страница опубликована',
        message: `Публикация #${String(result.publication.id)}: тексты и секции вышли вместе.`,
      });
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  async function handlePageRollback(): Promise<void> {
    const page = panel.page;
    if (busy !== null || page === undefined || pageRollback === null) return;
    const publicationId = pageRollback;
    setBusy('pageRollback');
    setNotice(null);
    try {
      await client.runCommand(page.rollback, { publicationId });
      await load();
      setPageRollback(null);
      setNotice({
        variant: 'success',
        title: 'Страница откатена',
        message: `Тексты и секции возвращены к публикации #${String(publicationId)}.`,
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
      const content = await client.runCommand<SiteContentState>(panel.commands.rollback, {
        expectedVersion: snapshot.content.draft.version,
        revisionId,
        ...(comment.trim() === '' ? {} : { comment: comment.trim() }),
      });
      const history = await refreshHistory();
      setRollbackCandidate(null);
      setState((previous) => applySavedState(previous, content, history ?? undefined));
      setNotice({
        variant: 'success',
        title: 'Откат опубликован',
        message: `Содержимое ревизии #${String(revisionId)} опубликовано как новая ревизия #${String(content.published.revisionId ?? '—')}.`,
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
            Ваша роль не позволяет менять лендинг. Поля и кнопки сохранения отключены.
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle>{panel.title}</CardTitle>
          <CardDescription>
            {panel.description ?? 'Типизированный контент с черновиком, ревизиями и публикацией.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="console-content-status">
            <Badge variant={state.content.dirty ? 'warning' : 'success'}>
              {state.content.dirty
                ? 'Есть неопубликованные изменения'
                : state.content.scheduled === null
                  ? 'Опубликовано'
                  : 'Запланировано'}
            </Badge>
            {state.content.scheduled !== null && (
              <Badge variant="secondary">
                Выйдет {formatDateTime(state.content.scheduled.publishAt)}
              </Badge>
            )}
            {formDirty && <Badge variant="warning">Есть несохранённые изменения</Badge>}
            <span className="console-meta">
              Черновик v{String(state.content.draft.version)} · обновлён{' '}
              {formatDateTime(state.content.draft.updatedAt)}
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
          <CardTitle>Черновик</CardTitle>
          <CardDescription>
            Черновик можно сохранить неполным. Публикация проверит обязательные поля.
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

            {panel.fields.map((field) => (
              <ContentField
                key={field.key}
                panelId={panel.id}
                field={field}
                value={state.form[field.key] ?? ''}
                error={fieldErrors[field.key]}
                disabled={working}
                onChange={(value) => {
                  updateField(field.key, value);
                }}
              />
            ))}

            <div className="console-field">
              <Label htmlFor={`console-content-${panel.id}-publish-at`}>
                Опубликовать по расписанию
              </Label>
              <Input
                id={`console-content-${panel.id}-publish-at`}
                type="datetime-local"
                value={publishAt}
                disabled={working}
                onChange={(event) => {
                  setPublishAt(event.target.value);
                }}
              />
              <p className="console-help">
                Пусто — сразу. Время в вашем часовом поясе; до наступления срока публичная страница
                не меняется.
              </p>
            </div>

            <div className="console-field">
              <Label htmlFor={`console-content-${panel.id}-comment`}>Комментарий к ревизии</Label>
              <Input
                id={`console-content-${panel.id}-comment`}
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
              {state.content.scheduled !== null && panel.commands.cancelSchedule !== undefined && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleCancelSchedule()}
                  disabled={working}
                >
                  {busy === 'cancel' ? 'Отмена…' : 'Отменить расписание'}
                </Button>
              )}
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

      {panel.page !== undefined && (
        <Card>
          <CardHeader>
            <CardTitle>Публикация страницы</CardTitle>
            <CardDescription>
              Тексты и секции выходят вместе; откат возвращает оба слоя к выбранной паре ревизий.
            </CardDescription>
          </CardHeader>
          <CardContent className="console-stack">
            <div className="console-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={() => void handlePagePublish()}
                disabled={working}
              >
                {busy === 'pagePublish' ? 'Публикация…' : 'Опубликовать страницу'}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void refreshPageList()}
                disabled={working}
              >
                {busy === 'pageList' ? 'Загрузка…' : 'Обновить список'}
              </Button>
            </div>
            {pageState.kind === 'error' && (
              <Alert variant="error">
                <AlertTitle>История публикаций недоступна</AlertTitle>
                <AlertDescription>{pageState.message}</AlertDescription>
              </Alert>
            )}
            {pageState.kind === 'ready' && pageState.items.length === 0 && (
              <p className="console-help">
                Страница ещё не публиковалась целиком — кнопка опубликует тексты вместе с секциями.
              </p>
            )}
            {pageState.kind === 'ready' && pageState.items.length > 0 && (
              <div className="console-table-wrap">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Публикация</TableHead>
                      <TableHead>Когда</TableHead>
                      <TableHead>Кто</TableHead>
                      <TableHead>Ревизии</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pageState.items.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell>
                          #{item.id}
                          {item.note === undefined ? null : (
                            <div className="console-help">{item.note}</div>
                          )}
                        </TableCell>
                        <TableCell>{formatDateTime(item.createdAt)}</TableCell>
                        <TableCell>{item.createdBy}</TableCell>
                        <TableCell className="console-help">
                          тексты #{item.contentRevisionId}, секции #{item.blocksRevisionId}
                        </TableCell>
                        <TableCell>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setPageRollback(item.id);
                            }}
                            disabled={working}
                          >
                            Откатить
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {pageRollback !== null && (
              <Alert variant="warning">
                <AlertTitle>Откатить страницу к публикации #{String(pageRollback)}?</AlertTitle>
                <AlertDescription>
                  Тексты и секции вернутся к этой паре ревизий. Черновики заменятся; несохранённые
                  правки пропадут.
                </AlertDescription>
                <div className="console-alert-actions">
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => void handlePageRollback()}
                    disabled={working}
                  >
                    {busy === 'pageRollback' ? 'Откат…' : 'Откатить'}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setPageRollback(null);
                    }}
                    disabled={working}
                  >
                    Отмена
                  </Button>
                </div>
              </Alert>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>История ревизий</CardTitle>
          <CardDescription>
            Откат создаёт новую ревизию из выбранной: история не переписывается.
          </CardDescription>
        </CardHeader>
        <CardContent className="console-stack">
          {rollbackCandidate !== null && (
            <Alert variant="warning">
              <AlertTitle>Откатить к ревизии #{String(rollbackCandidate)}?</AlertTitle>
              <AlertDescription>
                Содержимое выбранной ревизии будет опубликовано как новая. Черновик заменится ею;
                несохранённые правки пропадут.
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

          {compareRevisionId !== null &&
            (() => {
              const revision = state.history.find((item) => item.id === compareRevisionId);
              if (revision === undefined) return null;
              const changes = diffFields(
                revision.values,
                state.content.published.values,
                panel.fields.map((field) => ({ name: field.key, label: field.label })),
              );
              return (
                <RevisionDiffCard
                  title={`Изменения при откате к ревизии #${String(revision.id)}`}
                  description="Сравнение с текущей опубликованной версией: что именно заменится."
                  onClose={() => {
                    setCompareRevisionId(null);
                  }}
                >
                  <FieldDiffList
                    changes={changes}
                    emptyMessage="Эта ревизия совпадает с опубликованной версией"
                  />
                </RevisionDiffCard>
              );
            })()}

          {state.history.length === 0 ? (
            <Alert variant="info">
              <AlertTitle>Публикаций ещё не было</AlertTitle>
              <AlertDescription>
                Сохраните черновик и опубликуйте его — появится первая ревизия.
              </AlertDescription>
            </Alert>
          ) : (
            <ol className="console-revision-list">
              {state.history.map((revision) => {
                const preview = revisionPreview(panel.fields, revision.values);
                return (
                  <li key={revision.id} className="console-revision">
                    <div className="console-revision-head">
                      <strong>Ревизия #{revision.id}</strong>
                      {revision.isPublished && <Badge variant="success">опубликована</Badge>}
                      {revision.isScheduled && <Badge variant="secondary">запланирована</Badge>}
                      {revision.sourceRevisionId !== undefined && (
                        <Badge variant="outline">откат из #{revision.sourceRevisionId}</Badge>
                      )}
                    </div>
                    <p className="console-meta">
                      {formatDateTime(revision.createdAt)} · {revision.createdBy}
                      {revision.comment === undefined ? '' : ` · ${revision.comment}`}
                    </p>
                    {preview !== '' && <p className="console-revision-preview">{preview}</p>}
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
                );
              })}
            </ol>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

interface ContentFieldProps {
  readonly panelId: string;
  readonly field: AdminContentField;
  readonly value: string;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}

function ContentField({
  panelId,
  field,
  value,
  error,
  disabled,
  onChange,
}: ContentFieldProps): JSX.Element {
  const id = `console-content-${panelId}-${field.key}`;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy =
    [field.description === undefined ? '' : helpId, error === undefined ? '' : errorId]
      .filter((part) => part !== '')
      .join(' ') || undefined;
  return (
    <div className="console-field">
      <Label htmlFor={id}>
        {field.label}
        {field.required && <span className="console-required"> *</span>}
      </Label>
      {field.kind === 'textarea' ? (
        <Textarea
          id={id}
          value={value}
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
          value={value}
          maxLength={field.maxLength}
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

function formFromValues(
  fields: readonly AdminContentField[],
  values: Readonly<Record<string, string>>,
): Record<string, string> {
  const form: Record<string, string> = {};
  for (const field of fields) {
    form[field.key] = values[field.key] ?? '';
  }
  return form;
}

function issuesByField(issues: readonly AdminIssue[]): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of issues) {
    const first = issue.path[0];
    const second = issue.path[1];
    const key = first === 'values' && typeof second === 'string' ? second : first;
    if (typeof key !== 'string' || key in errors) continue;
    errors[key] = issue.message;
  }
  return errors;
}

function revisionPreview(
  fields: readonly AdminContentField[],
  values: Readonly<Record<string, string>>,
): string {
  const first = fields[0];
  if (first === undefined) return '';
  const value = values[first.key] ?? '';
  return value.length > 140 ? `${value.slice(0, 139)}…` : value;
}

/** `datetime-local` — локальное время браузера; сервер ждёт ISO-инстант. */
function toIsoDate(value: string): string {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : value;
}
