import { useCallback, useEffect, useState, type JSX } from 'react';
import type { AdminRole, AdminUserSummary, AdminUsersPanelDescriptor } from '@angarika/admin';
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
import { isSessionError, type AdminClient } from './api.js';
import { errorMessage, formatDateTime } from './format.js';

export interface UsersPanelProps {
  readonly client: AdminClient;
  readonly panel: AdminUsersPanelDescriptor;
  readonly onSessionExpired: () => void;
}

type ListState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly users: readonly AdminUserSummary[] };

interface Notice {
  readonly variant: 'success' | 'error';
  readonly title: string;
  readonly message: string;
}

export function UsersPanel({ client, panel, onSessionExpired }: UsersPanelProps): JSX.Element {
  const [state, setState] = useState<ListState>({ kind: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<AdminRole>(
    panel.roles.find((item) => item.value === 'editor')?.value ?? panel.roles[0]?.value ?? 'viewer',
  );
  const [password, setPassword] = useState('');
  const [resetFor, setResetFor] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');

  const load = useCallback(async (): Promise<void> => {
    setState({ kind: 'loading' });
    try {
      const result = await client.runCommand<{ users: readonly AdminUserSummary[] }>(
        panel.commands.list,
        {},
      );
      // Сервер отдаёт `items`, но допускаем и `users` для совместимости.
      const users = (result as { items?: readonly AdminUserSummary[] }).items ?? result.users;
      setState({ kind: 'ready', users });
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

  async function run<T>(
    key: string,
    command: string,
    body: Record<string, unknown>,
    done: { readonly title: string; readonly message: string },
  ): Promise<T | null> {
    if (busy !== null) return null;
    setBusy(key);
    setNotice(null);
    try {
      const result = await client.runCommand<T>(command, body);
      setNotice({ variant: 'success', ...done });
      await load();
      return result;
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return null;
      }
      setNotice({ variant: 'error', title: 'Не удалось выполнить', message: errorMessage(error) });
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function handleCreate(): Promise<void> {
    if (username.trim() === '' || password.length < panel.policy.minLength) {
      setNotice({
        variant: 'error',
        title: 'Проверьте поля',
        message: `Логин обязателен, пароль — от ${String(panel.policy.minLength)} символов.`,
      });
      return;
    }
    const created = await run<AdminUserSummary>(
      'create',
      panel.commands.create,
      { username: username.trim(), role, password },
      {
        title: 'Пользователь создан',
        message: `${username.trim()} войдёт с этим паролем и ролью «${roleLabel(panel, role)}».`,
      },
    );
    if (created !== null) {
      setUsername('');
      setPassword('');
    }
  }

  async function handleRole(user: AdminUserSummary, next: AdminRole): Promise<void> {
    if (next === user.role) return;
    await run(
      `role:${user.id}`,
      panel.commands.setRole,
      { id: user.id, role: next },
      {
        title: 'Роль обновлена',
        message: `${user.username}: ${roleLabel(panel, next)}. Права действуют сразу.`,
      },
    );
  }

  async function handleDisabled(user: AdminUserSummary): Promise<void> {
    const next = !user.disabled;
    await run(
      `disabled:${user.id}`,
      panel.commands.setDisabled,
      { id: user.id, disabled: next },
      {
        title: next ? 'Пользователь отключён' : 'Пользователь включён',
        message: next
          ? `${user.username} сразу потерял доступ, сессии завершены.`
          : `${user.username} снова может войти.`,
      },
    );
  }

  async function handleReset(user: AdminUserSummary): Promise<void> {
    if (resetPassword.length < panel.policy.minLength) {
      setNotice({
        variant: 'error',
        title: 'Пароль короткий',
        message: `Нужно от ${String(panel.policy.minLength)} символов.`,
      });
      return;
    }
    const result = await run<{ revoked: number }>(
      `reset:${user.id}`,
      panel.commands.resetPassword,
      { id: user.id, password: resetPassword },
      {
        title: 'Пароль сброшен',
        message: `Сессии ${user.username} завершены, пароль обновлён.`,
      },
    );
    if (result !== null) {
      setResetFor(null);
      setResetPassword('');
    }
  }

  const working = busy !== null;

  return (
    <div className="console-stack">
      <Card>
        <CardHeader>
          <CardTitle>Новый пользователь</CardTitle>
          <CardDescription>
            {panel.description ??
              'Роли: владелец, редактор (контент и медиа), наблюдатель (только чтение).'}
          </CardDescription>
        </CardHeader>
        <CardContent className="console-stack">
          <div className="console-form-grid">
            <div className="console-field">
              <Label htmlFor="console-new-username">Логин</Label>
              <Input
                id="console-new-username"
                value={username}
                disabled={working}
                autoComplete="off"
                placeholder="editor"
                onChange={(event) => {
                  setUsername(event.target.value);
                }}
              />
            </div>
            <div className="console-field">
              <Label htmlFor="console-new-role">Роль</Label>
              <select
                className="console-select"
                id="console-new-role"
                value={role}
                disabled={working}
                onChange={(event) => {
                  setRole(event.target.value as AdminRole);
                }}
              >
                {panel.roles.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="console-field">
            <Label htmlFor="console-new-password">Пароль</Label>
            <Input
              id="console-new-password"
              type="password"
              value={password}
              disabled={working}
              autoComplete="new-password"
              onChange={(event) => {
                setPassword(event.target.value);
              }}
            />
            <p className="console-help">
              Минимум {panel.policy.minLength} символов. Передайте пароль пользователю лично.
            </p>
          </div>
          {notice !== null && (
            <Alert variant={notice.variant}>
              <AlertTitle>{notice.title}</AlertTitle>
              <AlertDescription>{notice.message}</AlertDescription>
            </Alert>
          )}
          <div className="console-actions">
            <Button
              onClick={() => {
                void handleCreate();
              }}
              disabled={working || username.trim() === '' || password === ''}
            >
              {busy === 'create' ? 'Создание…' : 'Создать пользователя'}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Пользователи</CardTitle>
          <CardDescription>Отключение и смена роли действуют на следующем запросе.</CardDescription>
        </CardHeader>
        <CardContent className="console-stack">
          {state.kind === 'loading' && (
            <div className="console-inline">
              <Spinner label="Загрузка пользователей" />
              <span>Чтение списка…</span>
            </div>
          )}
          {state.kind === 'error' && (
            <Alert variant="error">
              <AlertTitle>Не удалось прочитать пользователей</AlertTitle>
              <AlertDescription>{state.message}</AlertDescription>
            </Alert>
          )}
          {state.kind === 'ready' && (
            <ul className="console-users-list">
              {state.users.map((user) => (
                <li key={user.id} className="console-user-row">
                  <div className="console-user-meta">
                    <strong>{user.username}</strong>
                    <span className="console-meta">
                      создан {formatDateTime(user.createdAt)}
                      {user.mfaEnabled ? ' · 2FA' : ''}
                    </span>
                    {user.disabled && <Badge variant="warning">отключён</Badge>}
                  </div>
                  <div className="console-user-controls">
                    <select
                      className="console-select"
                      aria-label={`Роль ${user.username}`}
                      value={user.role}
                      disabled={working}
                      onChange={(event) => {
                        void handleRole(user, event.target.value as AdminRole);
                      }}
                    >
                      {panel.roles.map((item) => (
                        <option key={item.value} value={item.value}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={working}
                      aria-label={`${user.disabled ? 'Включить' : 'Отключить'} ${user.username}`}
                      onClick={() => {
                        void handleDisabled(user);
                      }}
                    >
                      {user.disabled ? 'Включить' : 'Отключить'}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={working}
                      aria-label={`Сбросить пароль ${user.username}`}
                      onClick={() => {
                        setResetFor(resetFor === user.id ? null : user.id);
                        setResetPassword('');
                      }}
                    >
                      Сбросить пароль
                    </Button>
                  </div>
                  {resetFor === user.id && (
                    <div className="console-user-reset">
                      <Input
                        aria-label={`Новый пароль ${user.username}`}
                        type="password"
                        value={resetPassword}
                        disabled={working}
                        autoComplete="new-password"
                        onChange={(event) => {
                          setResetPassword(event.target.value);
                        }}
                      />
                      <Button
                        size="sm"
                        disabled={working || resetPassword.length < panel.policy.minLength}
                        onClick={() => {
                          void handleReset(user);
                        }}
                      >
                        Сохранить пароль
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function roleLabel(panel: AdminUsersPanelDescriptor, role: AdminRole): string {
  return panel.roles.find((item) => item.value === role)?.label ?? role;
}
