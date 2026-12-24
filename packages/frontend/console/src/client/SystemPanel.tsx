import { useCallback, useEffect, useState, type JSX, type ReactNode } from 'react';
import type { AdminSystemInfo } from '@angarika/admin';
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
import type { AdminClient } from './api.js';
import { isSessionError } from './api.js';
import { errorMessage, formatDateTime, formatUptime } from './format.js';

export interface SystemPanelProps {
  readonly client: AdminClient;
  readonly onSessionExpired: () => void;
}

type SystemState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly info: AdminSystemInfo };

export function SystemPanel({ client, onSessionExpired }: SystemPanelProps): JSX.Element {
  const [state, setState] = useState<SystemState>({ kind: 'loading' });
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setRefreshing(true);
    try {
      const info = await client.system();
      setState({ kind: 'ready', info });
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setState({ kind: 'error', message: errorMessage(error) });
    } finally {
      setRefreshing(false);
    }
  }, [client, onSessionExpired]);

  useEffect(() => {
    void load();
  }, [load]);

  if (state.kind === 'loading') {
    return (
      <Card>
        <CardContent className="console-inline">
          <Spinner label="Загрузка сведений о системе" />
          <span>Чтение сведений о системе…</span>
        </CardContent>
      </Card>
    );
  }

  if (state.kind === 'error') {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Не удалось получить сведения</CardTitle>
          <CardDescription>Ответ `/api/system` не получен.</CardDescription>
        </CardHeader>
        <CardContent className="console-stack">
          <Alert variant="error">
            <AlertTitle>Ошибка</AlertTitle>
            <AlertDescription>{state.message}</AlertDescription>
          </Alert>
          <Button variant="outline" onClick={() => void load()} disabled={refreshing}>
            Повторить
          </Button>
        </CardContent>
      </Card>
    );
  }

  const { info } = state;
  const rows: readonly (readonly [string, ReactNode])[] = [
    ['Приложение', info.appName],
    ['Версия приложения', info.appVersion],
    ['Admin API', `v${String(info.apiVersion)}`],
    ['Версия консоли', info.adminVersion],
    ['Сборка', formatDateTime(info.buildTime)],
    ['Запущено', formatDateTime(info.startedAt)],
    ['Сейчас', formatDateTime(info.now)],
    ['Uptime', formatUptime(info.uptimeMs)],
    [
      'Health',
      <Badge
        key="health"
        variant={
          info.health === 'ok' ? 'success' : info.health === 'degraded' ? 'warning' : 'outline'
        }
      >
        {info.health}
      </Badge>,
    ],
  ];

  return (
    <Card>
      <CardHeader className="console-card-header-row">
        <div>
          <CardTitle>Сведения о приложении</CardTitle>
          <CardDescription>Только чтение: версии, health и время сборки.</CardDescription>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={refreshing}>
          {refreshing ? 'Обновление…' : 'Обновить'}
        </Button>
      </CardHeader>
      <CardContent>
        <dl className="console-defs">
          {rows.map(([label, value]) => (
            <div className="console-def-row" key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
