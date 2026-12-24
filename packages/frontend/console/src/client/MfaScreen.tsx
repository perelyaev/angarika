import { useState, type SubmitEvent, type JSX } from 'react';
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
} from '@angarika/ui';
import { errorMessage, formatDateTime } from './format.js';

export interface MfaScreenProps {
  readonly expiresAt: string;
  readonly onSubmit: (code: string) => Promise<void>;
  readonly onCancel: () => void;
}

/** Второй шаг входа: код TOTP или резервный код. */
export function MfaScreen({ expiresAt, onSubmit, onCancel }: MfaScreenProps): JSX.Element {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy || code.trim().length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(code.trim());
      setCode('');
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="console-login">
      <Card className="console-login-card">
        <CardHeader>
          <div className="console-brand-row">
            <span className="console-brand-mark" aria-hidden="true">
              A
            </span>
            <Badge variant="outline">2FA</Badge>
          </div>
          <CardTitle>Подтвердите вход</CardTitle>
          <CardDescription>
            Введите код из приложения-аутентификатора или один из резервных кодов.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="console-login-form" onSubmit={(event) => void handleSubmit(event)}>
            <div className="console-field">
              <Label htmlFor="console-mfa-code">Код подтверждения</Label>
              <Input
                id="console-mfa-code"
                name="code"
                type="text"
                inputMode="text"
                autoComplete="one-time-code"
                autoFocus
                value={code}
                maxLength={14}
                disabled={busy}
                aria-invalid={error === null ? undefined : true}
                aria-describedby="console-mfa-hint"
                onChange={(event) => {
                  setCode(event.target.value);
                }}
              />
              <p className="console-help" id="console-mfa-hint">
                Пароль принят. Код действует до {formatDateTime(expiresAt)}.
              </p>
            </div>
            {error !== null && (
              <Alert variant="error">
                <AlertTitle>Не удалось подтвердить</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="console-actions">
              <Button type="submit" disabled={busy || code.trim().length === 0}>
                {busy ? 'Проверка…' : 'Войти'}
              </Button>
              <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
                Назад
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
      <p className="console-login-footnote">Angarika Admin · второй фактор</p>
    </main>
  );
}
