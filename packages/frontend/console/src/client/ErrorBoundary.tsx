import { Component, type ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle, Button } from '@angarika/ui';

interface ErrorBoundaryProps {
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly error: Error | null;
}

/** Неизвестный сбой рендера не должен оставлять белый экран. */
export class ConsoleErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error('Неизвестная ошибка интерфейса'),
    };
  }

  render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return (
      <main className="console-root-error">
        <Alert variant="error">
          <AlertTitle>Ошибка интерфейса</AlertTitle>
          <AlertDescription>
            {error.message}. Перезагрузите страницу; данные и сессия не затронуты.
          </AlertDescription>
        </Alert>
        <Button
          variant="outline"
          onClick={() => {
            window.location.reload();
          }}
        >
          Перезагрузить
        </Button>
      </main>
    );
  }
}
