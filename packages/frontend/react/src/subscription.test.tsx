import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { createChatConnector } from './consumer.fixture.js';
import {
  useSubscription,
  type SubscriptionConnector,
  type UseSubscriptionOptions,
  type UseSubscriptionResult,
} from './subscription.js';
import { FakeSocket, type ChatInbound, type ChatOutbound } from './ws.fixture.js';

let latest: UseSubscriptionResult<ChatOutbound, ChatInbound> | undefined;

function getLatest(): UseSubscriptionResult<ChatOutbound, ChatInbound> {
  if (latest === undefined) throw new Error('хук ещё не рендерился');
  return latest;
}

interface SubscriptionViewProps {
  readonly connector: SubscriptionConnector<ChatOutbound, ChatInbound>;
  readonly options?: UseSubscriptionOptions<ChatOutbound>;
}

function SubscriptionView({ connector, options }: SubscriptionViewProps) {
  const subscription = useSubscription(connector, options);
  latest = subscription;

  return (
    <div>
      <span data-testid="connected">{String(subscription.isConnected)}</span>
      <span data-testid="data">{subscription.data?.text ?? 'none'}</span>
      <span data-testid="from">{subscription.data?.from ?? 'none'}</span>
      <span data-testid="error">
        {subscription.error instanceof Error ? subscription.error.message : 'none'}
      </span>
      <button
        type="button"
        onClick={() => {
          subscription.send({ text: 'ping' });
        }}
      >
        send
      </button>
      <button
        type="button"
        onClick={() => {
          subscription.close();
        }}
      >
        close
      </button>
      <button type="button" onClick={subscription.reconnect}>
        reconnect
      </button>
    </div>
  );
}

beforeEach(() => {
  FakeSocket.reset();
  latest = undefined;
});

afterEach(cleanup);

describe('useSubscription', () => {
  it('подключается при mount и отдаёт isConnected', () => {
    const connector = createChatConnector((url) => new FakeSocket(url));

    render(<SubscriptionView connector={connector} />);

    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0]?.url).toBe('/ws/chat');
    expect(screen.getByTestId('connected').textContent).toBe('true');
    expect(getLatest().isConnected).toBe(true);

    // Типы consumer fixture: data — сообщение, isConnected — boolean.
    expectTypeOf(getLatest().data).toEqualTypeOf<ChatOutbound | undefined>();
    expectTypeOf(getLatest().isConnected).toEqualTypeOf<boolean>();
    const send: (message: ChatInbound) => void = getLatest().send;
    expect(send).toBeTypeOf('function');
  });

  it('сообщение из сокета попадает в data и в onMessage', () => {
    const onMessage = vi.fn<(message: ChatOutbound) => void>();
    const connector = createChatConnector((url) => new FakeSocket(url));

    render(<SubscriptionView connector={connector} options={{ onMessage }} />);

    act(() => {
      FakeSocket.instances[0]?.emit({ from: 'server', text: 'hello' });
    });

    expect(screen.getByTestId('data').textContent).toBe('hello');
    expect(screen.getByTestId('from').textContent).toBe('server');
    expect(getLatest().data).toEqual({ from: 'server', text: 'hello' });
    expect(onMessage).toHaveBeenCalledWith({ from: 'server', text: 'hello' });
  });

  it('send отправляет сообщение через соединение', () => {
    const connector = createChatConnector((url) => new FakeSocket(url));

    render(<SubscriptionView connector={connector} />);
    fireEvent.click(screen.getByText('send'));

    expect(FakeSocket.instances[0]?.sent).toEqual([JSON.stringify({ text: 'ping' })]);
  });

  it('unmount закрывает соединение', () => {
    const connector = createChatConnector((url) => new FakeSocket(url));
    const { unmount } = render(<SubscriptionView connector={connector} />);
    const socket = FakeSocket.instances[0];
    expect(socket?.closed).toBe(false);

    unmount();

    expect(socket?.closed).toBe(true);
  });

  it('ошибка connector попадает в error и onError, isConnected=false', () => {
    const onError = vi.fn<(error: unknown) => void>();
    const connector: SubscriptionConnector<ChatOutbound, ChatInbound> = () => {
      throw new Error('ws down');
    };

    render(<SubscriptionView connector={connector} options={{ onError }} />);

    expect(screen.getByTestId('error').textContent).toBe('ws down');
    expect(screen.getByTestId('connected').textContent).toBe('false');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(getLatest().isConnected).toBe(false);
  });

  it('закрытие сокета сервером: isConnected=false и onClose(code, reason)', () => {
    const onClose = vi.fn<(code: number, reason: string) => void>();
    const connector = createChatConnector((url) => new FakeSocket(url));

    render(<SubscriptionView connector={connector} options={{ onClose }} />);

    act(() => {
      FakeSocket.instances[0]?.emitClose(1001, 'going away');
    });

    expect(screen.getByTestId('connected').textContent).toBe('false');
    expect(onClose).toHaveBeenCalledWith(1001, 'going away');
  });

  it('смена deps закрывает старое соединение и открывает новое', () => {
    function DepsView({ room }: { readonly room: string }) {
      const connector = createChatConnector((url) => new FakeSocket(`${url}?room=${room}`));
      const subscription = useSubscription(connector, { deps: [room] });

      return <span data-testid="connected">{String(subscription.isConnected)}</span>;
    }

    const { rerender } = render(<DepsView room="a" />);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0]?.url).toBe('/ws/chat?room=a');

    rerender(<DepsView room="b" />);

    expect(FakeSocket.instances).toHaveLength(2);
    expect(FakeSocket.instances[0]?.closed).toBe(true);
    expect(FakeSocket.instances[1]?.url).toBe('/ws/chat?room=b');
    expect(screen.getByTestId('connected').textContent).toBe('true');
  });

  it('enabled=false не подключается', () => {
    const connector = vi.fn<SubscriptionConnector<ChatOutbound, ChatInbound>>(
      createChatConnector((url) => new FakeSocket(url)),
    );

    render(<SubscriptionView connector={connector} options={{ enabled: false }} />);

    expect(connector).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(screen.getByTestId('connected').textContent).toBe('false');
  });

  it('ручной close закрывает соединение и снимает isConnected', () => {
    const connector = createChatConnector((url) => new FakeSocket(url));

    render(<SubscriptionView connector={connector} />);
    fireEvent.click(screen.getByText('close'));

    expect(FakeSocket.instances[0]?.closed).toBe(true);
    expect(screen.getByTestId('connected').textContent).toBe('false');
  });

  it('reconnect пересоздаёт соединение', () => {
    const connector = createChatConnector((url) => new FakeSocket(url));

    render(<SubscriptionView connector={connector} />);
    fireEvent.click(screen.getByText('reconnect'));

    expect(FakeSocket.instances).toHaveLength(2);
    expect(FakeSocket.instances[0]?.closed).toBe(true);
    expect(screen.getByTestId('connected').textContent).toBe('true');
  });

  it('StrictMode-safe: дубль эффекта закрывается, последнее соединение живо', () => {
    const connector = createChatConnector((url) => new FakeSocket(url));

    render(
      <StrictMode>
        <SubscriptionView connector={connector} />
      </StrictMode>,
    );

    expect(FakeSocket.instances.length).toBeGreaterThanOrEqual(2);
    expect(FakeSocket.instances[0]?.closed).toBe(true);

    act(() => {
      FakeSocket.instances.at(-1)?.emit({ text: 'after-strict' });
    });

    expect(screen.getByTestId('data').textContent).toBe('after-strict');
    expect(screen.getByTestId('connected').textContent).toBe('true');
  });

  it('SSR: renderToString не подключается, isConnected=false', () => {
    const connector = vi.fn<SubscriptionConnector<ChatOutbound, ChatInbound>>(() => {
      throw new Error('не должен подключаться в SSR');
    });

    const html = renderToString(<SubscriptionView connector={connector} />);

    expect(connector).not.toHaveBeenCalled();
    expect(html).toContain('false');
    expect(html).toContain('none');
  });
});
