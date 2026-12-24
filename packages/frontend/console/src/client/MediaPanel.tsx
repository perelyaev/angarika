import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import type { AdminMediaItem, AdminMediaPanelDescriptor } from '@angarika/admin';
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
  Spinner,
} from '@angarika/ui';
import { isSessionError, type AdminClient } from './api.js';
import { errorMessage, formatDateTime } from './format.js';

export interface MediaPanelProps {
  readonly client: AdminClient;
  readonly panel: AdminMediaPanelDescriptor;
  readonly onSessionExpired: () => void;
  /** Роль без права записи: только просмотр и копирование ссылок. */
  readonly readOnly?: boolean;
}

type ListState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly items: readonly AdminMediaItem[] };

interface Notice {
  readonly variant: 'success' | 'error';
  readonly title: string;
  readonly message: string;
}

export function MediaPanel({
  client,
  panel,
  onSessionExpired,
  readOnly = false,
}: MediaPanelProps): JSX.Element {
  const [state, setState] = useState<ListState>({ kind: 'loading' });
  const [busy, setBusy] = useState<'upload' | 'delete' | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setState({ kind: 'loading' });
    try {
      const result = await client.runCommand<{ items: readonly AdminMediaItem[] }>(
        panel.commands.list,
        { limit: 100 },
      );
      setState({ kind: 'ready', items: result.items });
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setState({ kind: 'error', message: errorMessage(error) });
    }
  }, [client, onSessionExpired, panel.commands.list]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleUpload(file: File | undefined): Promise<void> {
    if (file === undefined || busy !== null) return;
    if (file.size > panel.maxBytes) {
      setNotice({
        variant: 'error',
        title: 'Файл слишком большой',
        message: `Максимум ${String(Math.floor(panel.maxBytes / 1024))} КиБ.`,
      });
      if (inputRef.current !== null) inputRef.current.value = '';
      return;
    }
    setBusy('upload');
    setNotice(null);
    try {
      const dataBase64 = await readBase64(file);
      const item = await client.runCommand<AdminMediaItem>(panel.commands.upload, {
        filename: file.name,
        ...(file.type === '' ? {} : { contentType: file.type }),
        dataBase64,
      });
      setNotice({
        variant: 'success',
        title: 'Изображение загружено',
        message: `Ссылка для блока: ${item.url}`,
      });
      await load();
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setNotice({ variant: 'error', title: 'Не удалось загрузить', message: errorMessage(error) });
    } finally {
      setBusy(null);
      if (inputRef.current !== null) inputRef.current.value = '';
    }
  }

  async function handleDelete(item: AdminMediaItem): Promise<void> {
    if (busy !== null) return;
    setBusy('delete');
    setNotice(null);
    try {
      await client.runCommand(panel.commands.delete, { id: item.id });
      setNotice({
        variant: 'success',
        title: 'Изображение удалено',
        message: `${item.filename} больше не отдаётся по ссылке.`,
      });
      await load();
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setNotice({ variant: 'error', title: 'Не удалось удалить', message: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  }

  async function handleCopy(item: AdminMediaItem): Promise<void> {
    // В небезопасном контексте (http) Clipboard API отсутствует, хотя типы
    // обещают обратное.
    const clipboard = navigator.clipboard as Clipboard | undefined;
    if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
      setNotice({
        variant: 'error',
        title: 'Буфер обмена недоступен',
        message: 'Скопируйте ссылку вручную: она показана под картинкой.',
      });
      return;
    }
    try {
      await clipboard.writeText(item.url);
      setNotice({ variant: 'success', title: 'Ссылка скопирована', message: item.url });
    } catch {
      setNotice({
        variant: 'error',
        title: 'Не удалось скопировать',
        message: 'Выделите ссылку и скопируйте вручную.',
      });
    }
  }

  const working = busy !== null || readOnly;

  return (
    <div className="console-stack">
      {readOnly && (
        <Alert variant="info">
          <AlertTitle>Только чтение</AlertTitle>
          <AlertDescription>
            Загрузка и удаление недоступны вашей роли; ссылки можно скопировать.
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Медиатека</CardTitle>
          <CardDescription>
            {panel.description ??
              'Изображения лендинга. Ссылка из списка подходит для блока «Изображение».'}
          </CardDescription>
        </CardHeader>
        <CardContent className="console-stack">
          <div className="console-field">
            <label className="console-file" htmlFor={`console-media-${panel.id}`}>
              <span>Загрузить изображение</span>
              <input
                ref={inputRef}
                id={`console-media-${panel.id}`}
                type="file"
                accept={panel.accept.join(',')}
                disabled={working}
                onChange={(event) => {
                  void handleUpload(event.target.files?.[0]);
                }}
              />
            </label>
            <p className="console-help">
              {panel.accept.join(', ')} · до {Math.floor(panel.maxBytes / 1024)} КиБ. Тип
              проверяется по содержимому файла.
            </p>
          </div>

          {notice !== null && (
            <Alert variant={notice.variant}>
              <AlertTitle>{notice.title}</AlertTitle>
              <AlertDescription>{notice.message}</AlertDescription>
            </Alert>
          )}

          <div className="console-actions">
            <Button variant="outline" size="sm" onClick={() => void load()} disabled={working}>
              Обновить список
            </Button>
            {busy === 'upload' && <span className="console-meta">Загрузка…</span>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Изображения</CardTitle>
          <CardDescription>Ссылки постоянные: файл адресуется случайным id.</CardDescription>
        </CardHeader>
        <CardContent className="console-stack">
          {state.kind === 'loading' && (
            <div className="console-inline">
              <Spinner label="Загрузка списка" />
              <span>Чтение медиатеки…</span>
            </div>
          )}
          {state.kind === 'error' && (
            <Alert variant="error">
              <AlertTitle>Не удалось прочитать медиатеку</AlertTitle>
              <AlertDescription>{state.message}</AlertDescription>
            </Alert>
          )}
          {state.kind === 'ready' && state.items.length === 0 && (
            <Alert variant="info">
              <AlertTitle>Изображений пока нет</AlertTitle>
              <AlertDescription>
                Загрузите PNG, JPEG, WebP или GIF — появится ссылка для блока «Изображение».
              </AlertDescription>
            </Alert>
          )}
          {state.kind === 'ready' && state.items.length > 0 && (
            <ul className="console-media-list">
              {state.items.map((item) => (
                <li key={item.id} className="console-media-item">
                  <img
                    className="console-media-thumb"
                    src={item.url}
                    alt={item.filename}
                    loading="lazy"
                  />
                  <div className="console-media-meta">
                    <strong>{item.filename}</strong>
                    <span className="console-meta">
                      {formatBytes(item.bytes)} · {formatDateTime(item.createdAt)} ·{' '}
                      {item.createdBy}
                    </span>
                    <code className="console-media-url">{item.url}</code>
                    <div className="console-actions">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleCopy(item)}
                        disabled={working}
                      >
                        Скопировать ссылку
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleDelete(item)}
                        disabled={working}
                        aria-label={`Удалить ${item.filename}`}
                      >
                        Удалить
                      </Button>
                      <Badge variant="outline">{item.contentType}</Badge>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} Б`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} КиБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МиБ`;
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Не удалось прочитать файл'));
        return;
      }
      const comma = result.indexOf(',');
      resolve(comma < 0 ? result : result.slice(comma + 1));
    });
    reader.addEventListener('error', () => {
      reject(new Error('Не удалось прочитать файл'));
    });
    reader.readAsDataURL(file);
  });
}
