import { useCallback, useEffect, useState, type FormEvent, type JSX } from 'react';
import type { AdminSecurityPanelDescriptor, AdminSessionSummary } from '@angarika/admin';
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
} from '@angarika/ui';
import { AdminClientError, isSessionError, type AdminClient } from './api.js';
import { errorMessage, formatDateTime } from './format.js';

export interface SecurityPanelProps {
  readonly client: AdminClient;
  readonly panel: AdminSecurityPanelDescriptor;
  readonly onSessionExpired: () => void;
}

interface SessionsView {
  readonly items: readonly AdminSessionSummary[];
}

interface ChangePasswordResult {
  readonly sessionsRevoked: number;
  readonly updatedAt: string;
}

type SessionsState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly items: readonly AdminSessionSummary[] };

interface Notice {
  readonly variant: 'success' | 'error' | 'warning';
  readonly title: string;
  readonly message: string;
}

export function SecurityPanel({
  client,
  panel,
  onSessionExpired,
}: SecurityPanelProps): JSX.Element {
  const [sessions, setSessions] = useState<SessionsState>({ kind: 'loading' });
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeatPassword, setRepeatPassword] = useState('');
  const [busy, setBusy] = useState<'password' | 'session' | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [notice, setNotice] = useState<Notice | null>(null);

  const loadSessions = useCallback(async (): Promise<void> => {
    setSessions({ kind: 'loading' });
    try {
      const view = await client.runCommand<SessionsView>(panel.commands.sessions, {});
      setSessions({ kind: 'ready', items: view.items });
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setSessions({ kind: 'error', message: errorMessage(error) });
    }
  }, [client, onSessionExpired, panel.commands.sessions]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  function handleError(error: unknown): void {
    if (isSessionError(error)) {
      onSessionExpired();
      return;
    }
    if (error instanceof AdminClientError && error.code === 'cancelled') return;
    if (error instanceof AdminClientError && error.issues !== undefined) {
      const errors: Record<string, string> = {};
      for (const issue of error.issues) {
        const field = issue.path[0];
        if (typeof field === 'string' && !(field in errors)) errors[field] = issue.message;
      }
      setFieldErrors(errors);
    }
    setNotice({ variant: 'error', title: 'Не удалось выполнить', message: errorMessage(error) });
  }

  async function handleChangePassword(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy !== null) return;
    setFieldErrors({});
    setNotice(null);
    if (newPassword !== repeatPassword) {
      setFieldErrors({ repeatPassword: 'Пароли не совпадают' });
      return;
    }
    if (newPassword.length < panel.policy.minLength) {
      setFieldErrors({
        newPassword: `Пароль должен быть не короче ${String(panel.policy.minLength)} символов`,
      });
      return;
    }
    setBusy('password');
    try {
      const result = await client.runCommand<ChangePasswordResult>(panel.commands.changePassword, {
        currentPassword,
        newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setRepeatPassword('');
      setNotice({
        variant: 'success',
        title: 'Пароль изменён',
        message:
          result.sessionsRevoked === 0
            ? 'Других активных сессий не было. Хеш сохранён в SQLite — env-переменная больше не нужна.'
            : `Завершено других сессий: ${String(result.sessionsRevoked)}. Хеш сохранён в SQLite — env-переменная больше не нужна.`,
      });
      await loadSessions();
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  async function handleRevoke(session: AdminSessionSummary): Promise<void> {
    if (busy !== null) return;
    setBusy('session');
    setNotice(null);
    try {
      await client.runCommand(panel.commands.revokeSession, { id: session.id });
      if (session.current) {
        onSessionExpired();
        return;
      }
      setNotice({
        variant: 'success',
        title: 'Сессия завершена',
        message: `Устройство «${describeSession(session)}» больше не имеет доступа.`,
      });
      await loadSessions();
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  async function handleLogoutEverywhere(): Promise<void> {
    if (busy !== null) return;
    setBusy('session');
    setNotice(null);
    try {
      await client.runCommand(panel.commands.logoutEverywhere, {});
      onSessionExpired();
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  const working = busy !== null;
  const items = sessions.kind === 'ready' ? sessions.items : [];

  return (
    <div className="console-stack">
      <Card>
        <CardHeader>
          <CardTitle>Сменить пароль</CardTitle>
          <CardDescription>
            Текущий пароль обязателен. После смены остальные сессии завершаются, текущая остаётся
            активной.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="console-form"
            onSubmit={(event) => void handleChangePassword(event)}
            noValidate
          >
            {notice !== null && (
              <Alert variant={notice.variant}>
                <AlertTitle>{notice.title}</AlertTitle>
                <AlertDescription>{notice.message}</AlertDescription>
              </Alert>
            )}

            <div className="console-field">
              <Label htmlFor="console-security-current">Текущий пароль</Label>
              <Input
                id="console-security-current"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                disabled={working}
                aria-invalid={fieldErrors.currentPassword === undefined ? undefined : true}
                onChange={(event) => {
                  setCurrentPassword(event.target.value);
                }}
              />
              {fieldErrors.currentPassword !== undefined && (
                <p className="console-error">{fieldErrors.currentPassword}</p>
              )}
            </div>

            <div className="console-field">
              <Label htmlFor="console-security-new">Новый пароль</Label>
              <Input
                id="console-security-new"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                disabled={working}
                aria-invalid={fieldErrors.newPassword === undefined ? undefined : true}
                aria-describedby="console-security-hint"
                onChange={(event) => {
                  setNewPassword(event.target.value);
                }}
              />
              <p className="console-help" id="console-security-hint">
                Не короче {panel.policy.minLength} символов. Длинная фраза надёжнее короткого пароля
                со спецсимволами.
              </p>
              {fieldErrors.newPassword !== undefined && (
                <p className="console-error">{fieldErrors.newPassword}</p>
              )}
            </div>

            <div className="console-field">
              <Label htmlFor="console-security-repeat">Повторите новый пароль</Label>
              <Input
                id="console-security-repeat"
                type="password"
                autoComplete="new-password"
                value={repeatPassword}
                disabled={working}
                aria-invalid={fieldErrors.repeatPassword === undefined ? undefined : true}
                onChange={(event) => {
                  setRepeatPassword(event.target.value);
                }}
              />
              {fieldErrors.repeatPassword !== undefined && (
                <p className="console-error">{fieldErrors.repeatPassword}</p>
              )}
            </div>

            <div className="console-actions">
              <Button
                type="submit"
                disabled={
                  working || currentPassword === '' || newPassword === '' || repeatPassword === ''
                }
              >
                {busy === 'password' ? 'Смена пароля…' : 'Сменить пароль'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Активные сессии</CardTitle>
          <CardDescription>
            Список строится по серверным сессиям: cookie-токены не покидают сервер.
          </CardDescription>
        </CardHeader>
        <CardContent className="console-stack">
          {sessions.kind === 'loading' && (
            <div className="console-inline">
              <Spinner label="Загрузка сессий" />
              <span>Чтение сессий…</span>
            </div>
          )}
          {sessions.kind === 'error' && (
            <Alert variant="error">
              <AlertTitle>Не удалось прочитать сессии</AlertTitle>
              <AlertDescription>{sessions.message}</AlertDescription>
            </Alert>
          )}
          {sessions.kind === 'ready' && items.length === 0 && (
            <Alert variant="info">
              <AlertTitle>Активных сессий нет</AlertTitle>
              <AlertDescription>Следующий вход создаст новую сессию.</AlertDescription>
            </Alert>
          )}
          {items.length > 0 && (
            <ol className="console-session-list">
              {items.map((session) => (
                <li key={session.id} className="console-session">
                  <div className="console-session-head">
                    <strong>{describeSession(session)}</strong>
                    {session.current && <Badge variant="success">текущая</Badge>}
                  </div>
                  <p className="console-meta">
                    Начата {formatDateTime(session.createdAt)} · истекает{' '}
                    {formatDateTime(session.expiresAt)}
                    {session.ip === undefined ? '' : ` · ${session.ip}`}
                  </p>
                  <div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleRevoke(session)}
                      disabled={working}
                    >
                      {session.current ? 'Выйти здесь' : 'Завершить'}
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
          )}
          <div className="console-actions">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadSessions()}
              disabled={working}
            >
              Обновить список
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void handleLogoutEverywhere()}
              disabled={working}
            >
              Выйти на всех устройствах
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function describeSession(session: AdminSessionSummary): string {
  const agent = session.userAgent ?? '';
  if (agent.includes('Firefox')) return 'Firefox';
  if (agent.includes('Edg/')) return 'Edge';
  if (agent.includes('Chrome')) return 'Chrome';
  if (agent.includes('Safari')) return 'Safari';
  if (agent.includes('curl')) return 'curl';
  return 'Устройство без User-Agent';
}
