import { useCallback, useEffect, useState, type JSX } from 'react';
import type {
  AdminAuthenticatedSession,
  AdminManifest,
  AdminMfaChallenge,
  AdminPanelDescriptor,
} from '@angarika/admin';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Spinner,
} from '@angarika/ui';
import { AdminClient, isSessionError } from './api.js';
import { ConsoleErrorBoundary } from './ErrorBoundary.js';
import { ConsoleShell } from './ConsoleShell.js';
import { LoginScreen } from './LoginScreen.js';
import { MfaScreen } from './MfaScreen.js';
import { errorMessage } from './format.js';

export interface AppProps {
  /** Инъекция клиента для тестов; по умолчанию same-origin Admin API. */
  readonly client?: AdminClient;
}

type AppState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'mfa'; readonly challenge: AdminMfaChallenge }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly session: AdminAuthenticatedSession;
      readonly manifest: AdminManifest;
    };

const defaultClient = new AdminClient();

export function App({ client: providedClient }: AppProps = {}): JSX.Element {
  const client = providedClient ?? defaultClient;
  const [state, setState] = useState<AppState>({ kind: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const panelId = useHashPanelId();

  useEffect(() => {
    const lifecycle = { cancelled: false };
    setState({ kind: 'loading' });
    void (async () => {
      try {
        const session = await client.session();
        if (lifecycle.cancelled) return;
        if (!session.authenticated) {
          setState({ kind: 'anonymous' });
          return;
        }
        const manifest = await client.manifest();
        setState({ kind: 'ready', session, manifest });
      } catch (error) {
        if (lifecycle.cancelled) return;
        if (isSessionError(error)) {
          setState({ kind: 'anonymous' });
          return;
        }
        setState({ kind: 'error', message: errorMessage(error) });
      }
    })();
    return () => {
      lifecycle.cancelled = true;
    };
  }, [client, reloadToken]);

  const handleLogin = useCallback(
    async (password: string, username: string): Promise<void> => {
      const result = await client.login(password, username);
      if ('mfaRequired' in result) {
        setState({ kind: 'mfa', challenge: result });
        return;
      }
      const manifest = await client.manifest();
      setState({ kind: 'ready', session: result, manifest });
    },
    [client],
  );

  const handleMfa = useCallback(
    async (code: string): Promise<void> => {
      if (state.kind !== 'mfa') return;
      const session = await client.completeMfa(state.challenge.challengeToken, code);
      const manifest = await client.manifest();
      setState({ kind: 'ready', session, manifest });
    },
    [client, state],
  );

  const handleLogout = useCallback(async (): Promise<void> => {
    await client.logout();
    setState({ kind: 'anonymous' });
  }, [client]);

  const handleSessionExpired = useCallback((): void => {
    setState({ kind: 'anonymous' });
  }, []);

  let selectedPanel: AdminPanelDescriptor | undefined;
  if (state.kind === 'ready') {
    selectedPanel =
      state.manifest.panels.find((panel) => panel.id === panelId) ?? state.manifest.panels[0];
  }

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title =
      selectedPanel === undefined ? 'Angarika Admin' : `${selectedPanel.title} — Angarika Admin`;
  }, [selectedPanel]);

  if (state.kind === 'loading') {
    return (
      <main className="console-centered">
        <Card className="console-status-card">
          <CardContent>
            <Spinner label="Загрузка консоли" />
            <p>Загрузка консоли…</p>
          </CardContent>
        </Card>
      </main>
    );
  }

  if (state.kind === 'anonymous') {
    return <LoginScreen onLogin={handleLogin} />;
  }

  if (state.kind === 'mfa') {
    return (
      <MfaScreen
        expiresAt={state.challenge.expiresAt}
        onSubmit={handleMfa}
        onCancel={() => {
          setState({ kind: 'anonymous' });
        }}
      />
    );
  }

  if (state.kind === 'error') {
    return (
      <main className="console-centered">
        <Card className="console-status-card">
          <CardHeader>
            <CardTitle>Консоль недоступна</CardTitle>
            <CardDescription>Не удалось получить сессию или манифест Admin API.</CardDescription>
          </CardHeader>
          <CardContent className="console-stack">
            <Alert variant="error">
              <AlertTitle>Ошибка загрузки</AlertTitle>
              <AlertDescription>{state.message}</AlertDescription>
            </Alert>
            <Button
              variant="outline"
              onClick={() => {
                setReloadToken((value) => value + 1);
              }}
            >
              Повторить
            </Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <ConsoleErrorBoundary>
      <ConsoleShell
        client={client}
        session={state.session}
        manifest={state.manifest}
        {...(selectedPanel === undefined ? {} : { selectedPanel })}
        onLogout={handleLogout}
        onSessionExpired={handleSessionExpired}
      />
    </ConsoleErrorBoundary>
  );
}

function readHashPanelId(): string {
  const hash = window.location.hash.replace(/^#\/?/u, '');
  if (hash === '') return '';
  try {
    return decodeURIComponent(hash);
  } catch {
    return hash;
  }
}

function useHashPanelId(): string {
  const [panelId, setPanelId] = useState(readHashPanelId);
  useEffect(() => {
    const onChange = (): void => {
      setPanelId(readHashPanelId());
    };
    window.addEventListener('hashchange', onChange);
    return () => {
      window.removeEventListener('hashchange', onChange);
    };
  }, []);
  return panelId;
}
