import { useCallback, useEffect, useState, type SubmitEvent, type JSX } from 'react';
import type {
  AdminMfaStatus,
  AdminSecurityPanelDescriptor,
  AdminSessionSummary,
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
  const [mfa, setMfa] = useState<AdminMfaStatus | null>(null);
  const [mfaSetup, setMfaSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [mfaCodes, setMfaCodes] = useState<readonly string[] | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaPassword, setMfaPassword] = useState('');
  const [mfaBusy, setMfaBusy] = useState<'start' | 'confirm' | 'disable' | null>(null);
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

  const loadMfa = useCallback(async (): Promise<void> => {
    const command = panel.commands.mfaStatus;
    if (command === undefined) return;
    try {
      setMfa(await client.runCommand<AdminMfaStatus>(command, {}));
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setNotice({
        variant: 'error',
        title: 'Не удалось прочитать 2FA',
        message: errorMessage(error),
      });
    }
  }, [client, onSessionExpired, panel.commands.mfaStatus]);

  useEffect(() => {
    void loadSessions();
    void loadMfa();
  }, [loadMfa, loadSessions]);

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

  async function handleChangePassword(event: SubmitEvent<HTMLFormElement>): Promise<void> {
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

  async function handleStartMfa(): Promise<void> {
    const command = panel.commands.mfaStart;
    if (command === undefined || mfaBusy !== null) return;
    setMfaBusy('start');
    setNotice(null);
    try {
      const result = await client.runCommand<{ secret: string; otpauthUrl: string }>(command, {});
      setMfaSetup(result);
      setMfaCodes(null);
      setMfaCode('');
    } catch (error) {
      handleError(error);
    } finally {
      setMfaBusy(null);
    }
  }

  async function handleConfirmMfa(): Promise<void> {
    const command = panel.commands.mfaConfirm;
    if (command === undefined || mfaBusy !== null) return;
    setMfaBusy('confirm');
    setNotice(null);
    try {
      const result = await client.runCommand<{
        recoveryCodes: readonly string[];
        enabledAt: string;
      }>(command, { code: mfaCode.trim() });
      setMfaCodes(result.recoveryCodes);
      setMfaSetup(null);
      setMfaCode('');
      await loadMfa();
      setNotice({
        variant: 'success',
        title: 'Двухфакторный вход включён',
        message: 'При следующем входе понадобится код из приложения.',
      });
    } catch (error) {
      handleError(error);
    } finally {
      setMfaBusy(null);
    }
  }

  async function handleDisableMfa(): Promise<void> {
    const command = panel.commands.mfaDisable;
    if (command === undefined || mfaBusy !== null) return;
    setMfaBusy('disable');
    setNotice(null);
    try {
      await client.runCommand(command, { password: mfaPassword, code: mfaCode.trim() });
      setMfaPassword('');
      setMfaCode('');
      await loadMfa();
      setNotice({
        variant: 'success',
        title: 'Двухфакторный вход выключен',
        message: 'Вход снова выполняется только по паролю.',
      });
    } catch (error) {
      handleError(error);
    } finally {
      setMfaBusy(null);
    }
  }

  const working = busy !== null || mfaBusy !== null;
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

      {panel.commands.mfaStatus !== undefined && (
        <Card>
          <CardHeader>
            <CardTitle>Двухфакторный вход</CardTitle>
            <CardDescription>
              Код из приложения-аутентификатора при каждом входе. Резервные коды — на случай потери
              телефона.
            </CardDescription>
          </CardHeader>
          <CardContent className="console-stack">
            <div className="console-content-status">
              <Badge variant={mfa?.enabled === true ? 'success' : 'outline'}>
                {mfa === null
                  ? 'Состояние неизвестно'
                  : mfa.enabled
                    ? 'Включён'
                    : mfa.pending
                      ? 'Ожидает подтверждения'
                      : 'Выключен'}
              </Badge>
              {mfa?.enabled === true && (
                <span className="console-meta">Резервных кодов: {mfa.recoveryCodesLeft}</span>
              )}
              {mfa?.enabledAt != null && (
                <span className="console-meta">Включён {formatDateTime(mfa.enabledAt)}</span>
              )}
            </div>

            {mfaCodes !== null && (
              <Alert variant="warning">
                <AlertTitle>Сохраните резервные коды</AlertTitle>
                <AlertDescription>
                  Каждый код одноразовый и больше не будет показан. Держите их отдельно от пароля.
                </AlertDescription>
                <pre className="console-recovery-codes">{mfaCodes.join('\n')}</pre>
                <div className="console-alert-actions">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setMfaCodes(null);
                      setMfaSetup(null);
                      setMfaCode('');
                    }}
                  >
                    Сохранил
                  </Button>
                </div>
              </Alert>
            )}

            {mfaSetup !== null && mfaCodes === null && (
              <div className="console-stack">
                <p className="console-help">
                  Добавьте секрет в приложение вручную или откройте otpauth-ссылку, затем введите
                  текущий код.
                </p>
                <code className="console-secret">{mfaSetup.secret}</code>
                <p className="console-meta console-secret-url">{mfaSetup.otpauthUrl}</p>
                <div className="console-field">
                  <Label htmlFor={`console-mfa-confirm-${panel.id}`}>Код из приложения</Label>
                  <Input
                    id={`console-mfa-confirm-${panel.id}`}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={mfaCode}
                    maxLength={14}
                    disabled={working}
                    onChange={(event) => {
                      setMfaCode(event.target.value);
                    }}
                  />
                </div>
                <div className="console-actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleConfirmMfa()}
                    disabled={working || mfaCode.trim().length < 6}
                  >
                    {mfaBusy === 'confirm' ? 'Проверка…' : 'Подтвердить и включить'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setMfaSetup(null);
                      setMfaCode('');
                    }}
                    disabled={working}
                  >
                    Отмена
                  </Button>
                </div>
              </div>
            )}

            {mfa?.enabled !== true && mfaSetup === null && mfaCodes === null && (
              <div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleStartMfa()}
                  disabled={working || panel.commands.mfaStart === undefined}
                >
                  {mfaBusy === 'start' ? 'Подготовка…' : 'Включить 2FA'}
                </Button>
              </div>
            )}

            {mfa?.enabled === true && mfaCodes === null && (
              <div className="console-stack">
                <div className="console-field">
                  <Label htmlFor={`console-mfa-password-${panel.id}`}>
                    Пароль для подтверждения
                  </Label>
                  <Input
                    id={`console-mfa-password-${panel.id}`}
                    type="password"
                    autoComplete="current-password"
                    value={mfaPassword}
                    disabled={working}
                    onChange={(event) => {
                      setMfaPassword(event.target.value);
                    }}
                  />
                </div>
                <div className="console-field">
                  <Label htmlFor={`console-mfa-disable-code-${panel.id}`}>
                    Код из приложения или резервный
                  </Label>
                  <Input
                    id={`console-mfa-disable-code-${panel.id}`}
                    autoComplete="one-time-code"
                    value={mfaCode}
                    maxLength={14}
                    disabled={working}
                    onChange={(event) => {
                      setMfaCode(event.target.value);
                    }}
                  />
                </div>
                <div>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => void handleDisableMfa()}
                    disabled={working || mfaPassword === '' || mfaCode.trim().length < 6}
                  >
                    {mfaBusy === 'disable' ? 'Выключение…' : 'Выключить 2FA'}
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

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
