import { useState, type SubmitEvent } from 'react';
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
import { errorMessage } from './format.js';

export interface LoginScreenProps {
  readonly onLogin: (password: string, username: string) => Promise<void>;
}

export function LoginScreen({ onLogin }: LoginScreenProps) {
  const [username, setUsername] = useState('owner');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy || password.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await onLogin(password, username);
      setPassword('');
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
            <Badge variant="outline">Admin</Badge>
          </div>
          <CardTitle>Вход в консоль</CardTitle>
          <CardDescription>
            Локальное управление приложением. Пароль проверяется на этом сервере, без Portal и
            внешних сервисов.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="console-login-form" onSubmit={(event) => void handleSubmit(event)}>
            <div className="console-field">
              <Label htmlFor="console-username">Логин</Label>
              <Input
                id="console-username"
                name="username"
                autoComplete="username"
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                }}
                disabled={busy}
              />
            </div>
            <div className="console-field">
              <Label htmlFor="console-password">Пароль</Label>
              <Input
                id="console-password"
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                }}
                disabled={busy}
                aria-invalid={error === null ? undefined : true}
              />
            </div>
            {error !== null && (
              <Alert variant="error">
                <AlertTitle>Не удалось войти</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <Button type="submit" disabled={busy || password.length === 0}>
              {busy ? 'Вход…' : 'Войти'}
            </Button>
          </form>
        </CardContent>
      </Card>
      <p className="console-login-footnote">Angarika Admin · работает без интернета и Portal</p>
    </main>
  );
}
