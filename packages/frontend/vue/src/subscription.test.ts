import { mount } from '@vue/test-utils';
import { createSSRApp, defineComponent, h, nextTick, ref, type Ref } from 'vue';
import { renderToString } from '@vue/server-renderer';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { createChatConnector } from './consumer.fixture.js';
import {
  useSubscription,
  type SubscriptionConnector,
  type UseSubscriptionOptions,
  type UseSubscriptionResult,
} from './subscription.js';
import { FakeSocket, type ChatInbound, type ChatOutbound } from './ws.fixture.js';

const mounted: { unmount: () => void }[] = [];
let latest: UseSubscriptionResult<ChatOutbound, ChatInbound> | undefined;

function getLatest(): UseSubscriptionResult<ChatOutbound, ChatInbound> {
  if (latest === undefined) throw new Error('composable ещё не монтировался');
  return latest;
}

function mountSubscription(
  connector: SubscriptionConnector<ChatOutbound, ChatInbound>,
  options?: UseSubscriptionOptions<ChatOutbound>,
) {
  const wrapper = mount(
    defineComponent({
      setup() {
        const subscription = useSubscription(connector, options);
        latest = subscription;

        return () =>
          h('div', [
            h('span', { 'data-testid': 'connected' }, String(subscription.isConnected.value)),
            h('span', { 'data-testid': 'data' }, subscription.data.value?.text ?? 'none'),
            h('span', { 'data-testid': 'from' }, subscription.data.value?.from ?? 'none'),
            h(
              'span',
              { 'data-testid': 'error' },
              subscription.error.value instanceof Error ? subscription.error.value.message : 'none',
            ),
            h(
              'button',
              {
                'data-testid': 'send',
                onClick: () => {
                  subscription.send({ text: 'ping' });
                },
              },
              'send',
            ),
            h(
              'button',
              {
                'data-testid': 'close',
                onClick: () => {
                  subscription.close();
                },
              },
              'close',
            ),
            h(
              'button',
              {
                'data-testid': 'reconnect',
                onClick: () => {
                  subscription.reconnect();
                },
              },
              'reconnect',
            ),
          ]);
      },
    }),
  );

  mounted.push(wrapper);
  return wrapper;
}

beforeEach(() => {
  FakeSocket.reset();
  latest = undefined;
});

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
});

describe('useSubscription (vue)', () => {
  it('подключается при mount и отдаёт isConnected', async () => {
    const connector = createChatConnector((url) => new FakeSocket(url));
    const wrapper = mountSubscription(connector);

    await nextTick();

    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0]?.url).toBe('/ws/chat');
    expect(wrapper.get('[data-testid="connected"]').text()).toBe('true');
    expect(getLatest().isConnected.value).toBe(true);

    expectTypeOf(getLatest().data).toEqualTypeOf<Ref<ChatOutbound | undefined>>();
    expectTypeOf(getLatest().isConnected).toEqualTypeOf<Ref<boolean>>();
    const send: (message: ChatInbound) => void = getLatest().send;
    expect(send).toBeTypeOf('function');
  });

  it('сообщение из сокета попадает в data и в onMessage', async () => {
    const onMessage = vi.fn<(message: ChatOutbound) => void>();
    const connector = createChatConnector((url) => new FakeSocket(url));
    const wrapper = mountSubscription(connector, { onMessage });

    FakeSocket.instances[0]?.emit({ from: 'server', text: 'hello' });
    await nextTick();

    expect(wrapper.get('[data-testid="data"]').text()).toBe('hello');
    expect(wrapper.get('[data-testid="from"]').text()).toBe('server');
    expect(getLatest().data.value).toEqual({ from: 'server', text: 'hello' });
    expect(onMessage).toHaveBeenCalledWith({ from: 'server', text: 'hello' });
  });

  it('send отправляет сообщение через соединение', async () => {
    const connector = createChatConnector((url) => new FakeSocket(url));
    const wrapper = mountSubscription(connector);

    await wrapper.get('[data-testid="send"]').trigger('click');

    expect(FakeSocket.instances[0]?.sent).toEqual([JSON.stringify({ text: 'ping' })]);
  });

  it('unmount (scope dispose) закрывает соединение', () => {
    const connector = createChatConnector((url) => new FakeSocket(url));
    const wrapper = mountSubscription(connector);
    const socket = FakeSocket.instances[0];
    expect(socket?.closed).toBe(false);

    wrapper.unmount();

    expect(socket?.closed).toBe(true);
  });

  it('ошибка connector попадает в error и onError, isConnected=false', async () => {
    const onError = vi.fn<(error: unknown) => void>();
    const connector: SubscriptionConnector<ChatOutbound, ChatInbound> = () => {
      throw new Error('ws down');
    };

    const wrapper = mountSubscription(connector, { onError });

    await nextTick();

    expect(wrapper.get('[data-testid="error"]').text()).toBe('ws down');
    expect(wrapper.get('[data-testid="connected"]').text()).toBe('false');
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('закрытие сокета сервером: isConnected=false и onClose(code, reason)', async () => {
    const onClose = vi.fn<(code: number, reason: string) => void>();
    const connector = createChatConnector((url) => new FakeSocket(url));
    const wrapper = mountSubscription(connector, { onClose });

    FakeSocket.instances[0]?.emitClose(1001, 'going away');
    await nextTick();

    expect(wrapper.get('[data-testid="connected"]').text()).toBe('false');
    expect(onClose).toHaveBeenCalledWith(1001, 'going away');
  });

  it('watch deps: смена deps закрывает старое соединение и открывает новое', async () => {
    const room = ref('a');

    const wrapper = mount(
      defineComponent({
        setup() {
          const connector = createChatConnector(
            (url) => new FakeSocket(`${url}?room=${room.value}`),
          );
          const subscription = useSubscription(connector, { deps: [room] });
          latest = subscription;

          return () =>
            h('span', { 'data-testid': 'connected' }, String(subscription.isConnected.value));
        },
      }),
    );
    mounted.push(wrapper);

    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0]?.url).toBe('/ws/chat?room=a');

    room.value = 'b';
    await nextTick();

    expect(FakeSocket.instances).toHaveLength(2);
    expect(FakeSocket.instances[0]?.closed).toBe(true);
    expect(FakeSocket.instances[1]?.url).toBe('/ws/chat?room=b');
    expect(wrapper.get('[data-testid="connected"]').text()).toBe('true');
  });

  it('enabled=false не подключается; enabled ref включает подписку', async () => {
    const enabled = ref(false);
    const connector = vi.fn<SubscriptionConnector<ChatOutbound, ChatInbound>>(
      createChatConnector((url) => new FakeSocket(url)),
    );

    const wrapper = mount(
      defineComponent({
        setup() {
          const subscription = useSubscription(connector, { enabled });
          latest = subscription;

          return () =>
            h('span', { 'data-testid': 'connected' }, String(subscription.isConnected.value));
        },
      }),
    );
    mounted.push(wrapper);

    expect(connector).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(wrapper.get('[data-testid="connected"]').text()).toBe('false');

    enabled.value = true;
    await nextTick();

    expect(connector).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(wrapper.get('[data-testid="connected"]').text()).toBe('true');
  });

  it('ручной close закрывает соединение и снимает isConnected', async () => {
    const connector = createChatConnector((url) => new FakeSocket(url));
    const wrapper = mountSubscription(connector);

    await wrapper.get('[data-testid="close"]').trigger('click');
    await nextTick();

    expect(FakeSocket.instances[0]?.closed).toBe(true);
    expect(wrapper.get('[data-testid="connected"]').text()).toBe('false');
  });

  it('reconnect пересоздаёт соединение', async () => {
    const connector = createChatConnector((url) => new FakeSocket(url));
    const wrapper = mountSubscription(connector);

    await wrapper.get('[data-testid="reconnect"]').trigger('click');
    await nextTick();

    expect(FakeSocket.instances).toHaveLength(2);
    expect(FakeSocket.instances[0]?.closed).toBe(true);
    expect(wrapper.get('[data-testid="connected"]').text()).toBe('true');
  });

  it('SSR: renderToString не подключается, isConnected=false', async () => {
    const connector = vi.fn<SubscriptionConnector<ChatOutbound, ChatInbound>>(() => {
      throw new Error('не должен подключаться в SSR');
    });

    const app = createSSRApp(
      defineComponent({
        setup() {
          const subscription = useSubscription(connector);

          return () =>
            h('div', [
              h('span', String(subscription.isConnected.value)),
              h('span', subscription.data.value?.text ?? 'none'),
            ]);
        },
      }),
    );

    const html = await renderToString(app);

    expect(connector).not.toHaveBeenCalled();
    expect(html).toContain('<span>false</span>');
    expect(html).toContain('<span>none</span>');
  });
});
