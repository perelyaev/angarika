import { useEffect, useRef, useState, type JSX } from 'react';
import type {
  AdminAuthenticatedSession,
  AdminBlocksPanelDescriptor,
  AdminContentPanelDescriptor,
  AdminManifest,
  AdminMediaPanelDescriptor,
  AdminUsersPanelDescriptor,
  AdminPanelDescriptor,
  AdminResourcePanelDescriptor,
  AdminSecurityPanelDescriptor,
  AdminSettingsPanelDescriptor,
} from '@angarika/admin';
import {
  Alert,
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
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
import type { AdminClient, DangerCommand } from './api.js';
import { isSessionError } from './api.js';
import { errorMessage } from './format.js';
import { BlocksPanel } from './BlocksPanel.js';
import { ContentPanel } from './ContentPanel.js';
import { ResourcePanel } from './ResourcePanel.js';
import { MediaPanel } from './MediaPanel.js';
import { UsersPanel } from './UsersPanel.js';
import { SecurityPanel } from './SecurityPanel.js';
import { SettingsPanel } from './SettingsPanel.js';
import { SystemPanel } from './SystemPanel.js';

export interface ConsoleShellProps {
  readonly client: AdminClient;
  readonly session: AdminAuthenticatedSession;
  readonly manifest: AdminManifest;
  readonly selectedPanel?: AdminPanelDescriptor;
  readonly onLogout: () => Promise<void>;
  readonly onSessionExpired: () => void;
}

export function ConsoleShell({
  client,
  session,
  manifest,
  selectedPanel,
  onLogout,
  onSessionExpired,
}: ConsoleShellProps): JSX.Element {
  // Роль без мутирующих команд (viewer) получает панели только на чтение.
  const readOnly = !manifest.commands.some((command) => command.mutates);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [pendingDanger, setPendingDanger] = useState<DangerCommand | null>(null);
  const dangerResolver = useRef<((approved: boolean) => void) | null>(null);

  useEffect(() => {
    client.setCommands(manifest.commands);
    client.setDangerGuard(
      (command) =>
        new Promise<boolean>((resolve) => {
          dangerResolver.current = resolve;
          setPendingDanger(command);
        }),
    );
    return () => {
      client.setDangerGuard(undefined);
      const pending = dangerResolver.current;
      dangerResolver.current = null;
      pending?.(false);
    };
  }, [client, manifest]);

  function settleDanger(approved: boolean): void {
    const resolve = dangerResolver.current;
    dangerResolver.current = null;
    setPendingDanger(null);
    resolve?.(approved);
  }

  async function handleLogout(): Promise<void> {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutError(null);
    try {
      await onLogout();
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setLogoutError(errorMessage(error));
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <div className="console-shell">
      <aside className="console-sidebar">
        <a className="console-brand" href="#/">
          <span className="console-brand-mark" aria-hidden="true">
            A
          </span>
          <span className="console-brand-text">
            <strong>Angarika</strong>
            <Badge variant="outline">admin</Badge>
          </span>
        </a>

        <nav className="console-nav" aria-label="Разделы консоли">
          {manifest.navigation.length === 0 ? (
            <p className="console-muted">Нет доступных разделов</p>
          ) : (
            <ul>
              {manifest.panels.map((panel) => {
                const active = selectedPanel?.id === panel.id;
                return (
                  <li key={panel.id}>
                    <a
                      className="console-nav-link"
                      href={`#/${encodeURIComponent(panel.id)}`}
                      aria-current={active ? 'page' : undefined}
                    >
                      <span className="console-nav-dot" aria-hidden="true" />
                      {panel.title}
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </nav>

        <div className="console-sidebar-footer">
          <div className="console-actor">
            <span className="console-muted">Владелец</span>
            <strong>{session.actor.id}</strong>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void handleLogout()}
            disabled={loggingOut}
          >
            {loggingOut ? 'Выход…' : 'Выйти'}
          </Button>
          {logoutError !== null && (
            <Alert variant="error">
              <AlertTitle>Не удалось выйти</AlertTitle>
              <AlertDescription>{logoutError}</AlertDescription>
            </Alert>
          )}
        </div>
      </aside>

      <main className="console-main">
        {selectedPanel === undefined ? (
          <Card className="console-status-card">
            <CardHeader>
              <CardTitle>Нет доступных разделов</CardTitle>
              <CardDescription>
                Для этого актора манифест не содержит панелей. Проверьте capabilities владельца.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Alert variant="info">
                <AlertTitle>Манифест пуст</AlertTitle>
                <AlertDescription>
                  Консоль строится по манифесту Admin API и не показывает скрытые разделы.
                </AlertDescription>
              </Alert>
            </CardContent>
          </Card>
        ) : (
          <>
            <header className="console-header">
              <div>
                <p className="console-eyebrow">Локальная консоль</p>
                <h1 className="console-title">{selectedPanel.title}</h1>
                {selectedPanel.description !== undefined && (
                  <p className="console-subtitle">{selectedPanel.description}</p>
                )}
              </div>
            </header>
            <PanelView
              key={selectedPanel.id}
              panel={selectedPanel}
              client={client}
              onSessionExpired={onSessionExpired}
              readOnly={readOnly}
            />
          </>
        )}
      </main>

      <AlertDialog
        open={pendingDanger !== null}
        onOpenChange={(open) => {
          if (!open) settleDanger(false);
        }}
      >
        <AlertDialogContent aria-label={pendingDanger?.title ?? 'Подтверждение'}>
          <AlertDialogHeader>
            <AlertDialogTitle>{pendingDanger?.title ?? ''}</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDanger?.description ?? 'Действие необратимо. Подтвердите выполнение.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              variant="destructive"
              onClick={() => {
                settleDanger(true);
              }}
            >
              Подтвердить
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                settleDanger(false);
              }}
            >
              Отмена
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

interface PanelViewProps {
  readonly panel: AdminPanelDescriptor;
  readonly client: AdminClient;
  readonly onSessionExpired: () => void;
  readonly readOnly: boolean;
}

function PanelView({ panel, client, onSessionExpired, readOnly }: PanelViewProps): JSX.Element {
  const kind: string = panel.kind;
  if (kind === 'settings') {
    return (
      <SettingsPanel
        client={client}
        panel={panel as AdminSettingsPanelDescriptor}
        onSessionExpired={onSessionExpired}
        readOnly={readOnly}
      />
    );
  }
  if (kind === 'system') {
    return <SystemPanel client={client} onSessionExpired={onSessionExpired} />;
  }
  if (kind === 'resource') {
    return (
      <ResourcePanel
        client={client}
        panel={panel as AdminResourcePanelDescriptor}
        onSessionExpired={onSessionExpired}
      />
    );
  }
  if (kind === 'content') {
    return (
      <ContentPanel
        client={client}
        panel={panel as AdminContentPanelDescriptor}
        onSessionExpired={onSessionExpired}
        readOnly={readOnly}
      />
    );
  }
  if (kind === 'blocks') {
    return (
      <BlocksPanel
        client={client}
        panel={panel as AdminBlocksPanelDescriptor}
        onSessionExpired={onSessionExpired}
        readOnly={readOnly}
      />
    );
  }
  if (kind === 'security') {
    return (
      <SecurityPanel
        client={client}
        panel={panel as AdminSecurityPanelDescriptor}
        onSessionExpired={onSessionExpired}
      />
    );
  }
  if (kind === 'media') {
    return (
      <MediaPanel
        client={client}
        panel={panel as AdminMediaPanelDescriptor}
        onSessionExpired={onSessionExpired}
        readOnly={readOnly}
      />
    );
  }
  if (kind === 'users') {
    return (
      <UsersPanel
        client={client}
        panel={panel as AdminUsersPanelDescriptor}
        onSessionExpired={onSessionExpired}
      />
    );
  }
  const unknown = panel as { readonly kind?: unknown; readonly title?: unknown };
  return (
    <Alert variant="warning">
      <AlertTitle>Панель не поддерживается</AlertTitle>
      <AlertDescription>
        Тип «{typeof unknown.kind === 'string' ? unknown.kind : 'unknown'}» добавлен более новой
        версией Admin API. Обновите консоль.
      </AlertDescription>
    </Alert>
  );
}

export function ConsoleLoading(): JSX.Element {
  return (
    <main className="console-centered">
      <Card className="console-status-card">
        <CardContent className="console-inline">
          <Spinner label="Загрузка" />
          <span>Загрузка панели…</span>
        </CardContent>
      </Card>
    </main>
  );
}
