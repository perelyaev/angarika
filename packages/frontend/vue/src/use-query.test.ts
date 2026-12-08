import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, nextTick, ref } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useQuery, type QueryFetcher, type UseQueryOptions } from './index.js';

const mounted: { unmount: () => void }[] = [];

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve: ((value: T) => void) | undefined;
  let reject: ((error: unknown) => void) | undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return {
    promise,
    resolve: (value) => {
      resolve?.(value);
    },
    reject: (error) => {
      reject?.(error);
    },
  };
}

function mountQuery(fetcher: QueryFetcher<string>, options?: UseQueryOptions<string>) {
  const wrapper = mount(
    defineComponent({
      setup() {
        const query = useQuery(fetcher, options);

        return () =>
          h('div', [
            h('span', { 'data-testid': 'loading' }, String(query.isLoading.value)),
            h('span', { 'data-testid': 'data' }, query.data.value ?? 'none'),
            h(
              'span',
              { 'data-testid': 'error' },
              query.error.value instanceof Error ? query.error.value.message : 'none',
            ),
            h(
              'button',
              {
                'data-testid': 'refetch',
                onClick: () => {
                  void query.refetch();
                },
              },
              'refetch',
            ),
          ]);
      },
    }),
  );

  mounted.push(wrapper);
  return wrapper;
}

describe('useQuery (vue)', () => {
  it('loading → data', async () => {
    const deferred = createDeferred<string>();
    const fetcher = vi.fn<QueryFetcher<string>>(() => deferred.promise);
    const wrapper = mountQuery(fetcher);

    expect(wrapper.get('[data-testid="loading"]').text()).toBe('true');
    expect(wrapper.get('[data-testid="data"]').text()).toBe('none');

    deferred.resolve('loaded');
    await flushPromises();

    expect(wrapper.get('[data-testid="data"]').text()).toBe('loaded');
    expect(wrapper.get('[data-testid="loading"]').text()).toBe('false');
  });

  it('error: сообщение и isLoading=false', async () => {
    const fetcher = vi.fn<QueryFetcher<string>>(() => Promise.reject(new Error('boom')));
    const wrapper = mountQuery(fetcher);

    await flushPromises();

    expect(wrapper.get('[data-testid="error"]').text()).toBe('boom');
    expect(wrapper.get('[data-testid="loading"]').text()).toBe('false');
  });

  it('enabled=false: fetcher не вызывается', () => {
    const fetcher = vi.fn<QueryFetcher<string>>(() => Promise.resolve('never'));
    const wrapper = mountQuery(fetcher, { enabled: false });

    expect(fetcher).not.toHaveBeenCalled();
    expect(wrapper.get('[data-testid="loading"]').text()).toBe('false');
  });

  it('initialData доступен сразу и не показывает загрузку', () => {
    const fetcher = vi.fn<QueryFetcher<string>>(() => Promise.resolve('fresh'));
    const wrapper = mountQuery(fetcher, { initialData: 'initial' });

    expect(wrapper.get('[data-testid="data"]').text()).toBe('initial');
    expect(wrapper.get('[data-testid="loading"]').text()).toBe('false');
  });

  it('refetch абортит предыдущий запрос и игнорирует устаревший ответ', async () => {
    const requests: Deferred<string>[] = [];
    const signals: AbortSignal[] = [];
    const fetcher = vi.fn<QueryFetcher<string>>((signal) => {
      signals.push(signal);
      const deferred = createDeferred<string>();
      requests.push(deferred);
      return deferred.promise;
    });

    const wrapper = mountQuery(fetcher);
    expect(signals).toHaveLength(1);

    await wrapper.get('[data-testid="refetch"]').trigger('click');
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);

    requests[1]?.resolve('second');
    await flushPromises();
    expect(wrapper.get('[data-testid="data"]').text()).toBe('second');

    requests[0]?.resolve('first');
    await flushPromises();
    expect(wrapper.get('[data-testid="data"]').text()).toBe('second');
  });

  it('unmount (scope dispose) абортит запрос', () => {
    const signals: AbortSignal[] = [];
    const fetcher = vi.fn<QueryFetcher<string>>((signal) => {
      signals.push(signal);
      return new Promise<string>(() => undefined);
    });

    const wrapper = mountQuery(fetcher);
    expect(signals[0]?.aborted).toBe(false);

    wrapper.unmount();

    expect(signals[0]?.aborted).toBe(true);
  });

  it('watch deps: изменение перезапускает запрос и абортит старый сигнал', async () => {
    const id = ref('a');
    const signals: AbortSignal[] = [];
    const fetcher = (signal: AbortSignal): Promise<string> => {
      signals.push(signal);
      return Promise.resolve(`id:${id.value}`);
    };

    const wrapper = mount(
      defineComponent({
        setup() {
          const query = useQuery(fetcher, { deps: [id] });
          return () => h('span', { 'data-testid': 'data' }, query.data.value ?? 'none');
        },
      }),
    );
    mounted.push(wrapper);

    await flushPromises();
    expect(wrapper.get('[data-testid="data"]').text()).toBe('id:a');

    id.value = 'b';
    await nextTick();
    await flushPromises();

    expect(wrapper.get('[data-testid="data"]').text()).toBe('id:b');
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('onSuccess и onError вызываются по результату', async () => {
    const onSuccess = vi.fn<(data: string) => void>();
    const onError = vi.fn<(error: unknown) => void>();
    const fetcher = vi.fn<QueryFetcher<string>>(() => Promise.resolve('ok'));

    mountQuery(fetcher, { onSuccess, onError });
    await flushPromises();

    expect(onSuccess).toHaveBeenCalledWith('ok');
    expect(onError).not.toHaveBeenCalled();
  });
});
