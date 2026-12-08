import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMutation, type MutationMutator } from './index.js';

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

function mountMutation(mutator: MutationMutator<string, number>) {
  const wrapper = mount(
    defineComponent({
      setup() {
        const mutation = useMutation(mutator);

        return () =>
          h('div', [
            h('span', { 'data-testid': 'pending' }, String(mutation.isPending.value)),
            h('span', { 'data-testid': 'data' }, mutation.data.value ?? 'none'),
            h(
              'span',
              { 'data-testid': 'error' },
              mutation.error.value instanceof Error ? mutation.error.value.message : 'none',
            ),
            h(
              'button',
              {
                'data-testid': 'run',
                onClick: () => {
                  void mutation.mutate(7);
                },
              },
              'run',
            ),
            h(
              'button',
              {
                'data-testid': 'reset',
                onClick: () => {
                  mutation.reset();
                },
              },
              'reset',
            ),
          ]);
      },
    }),
  );

  mounted.push(wrapper);
  return wrapper;
}

describe('useMutation (vue)', () => {
  it('mutate: pending → data', async () => {
    const deferred = createDeferred<string>();
    const mutator = vi.fn<MutationMutator<string, number>>((vars, signal) => {
      expect(vars).toBe(7);
      expect(signal.aborted).toBe(false);
      return deferred.promise;
    });

    const wrapper = mountMutation(mutator);
    expect(wrapper.get('[data-testid="pending"]').text()).toBe('false');

    await wrapper.get('[data-testid="run"]').trigger('click');
    expect(wrapper.get('[data-testid="pending"]').text()).toBe('true');

    deferred.resolve('done');
    await flushPromises();

    expect(wrapper.get('[data-testid="data"]').text()).toBe('done');
    expect(wrapper.get('[data-testid="pending"]').text()).toBe('false');
  });

  it('error: сообщение и pending снят', async () => {
    const mutator = vi.fn<MutationMutator<string, number>>(() =>
      Promise.reject(new Error('mutation failed')),
    );

    const wrapper = mountMutation(mutator);
    await wrapper.get('[data-testid="run"]').trigger('click');
    await flushPromises();

    expect(wrapper.get('[data-testid="error"]').text()).toBe('mutation failed');
    expect(wrapper.get('[data-testid="pending"]').text()).toBe('false');
  });

  it('reset очищает data/error/pending', async () => {
    const mutator = vi.fn<MutationMutator<string, number>>(() => Promise.resolve('done'));

    const wrapper = mountMutation(mutator);
    await wrapper.get('[data-testid="run"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="data"]').text()).toBe('done');

    await wrapper.get('[data-testid="reset"]').trigger('click');

    expect(wrapper.get('[data-testid="data"]').text()).toBe('none');
    expect(wrapper.get('[data-testid="error"]').text()).toBe('none');
    expect(wrapper.get('[data-testid="pending"]').text()).toBe('false');
  });

  it('unmount (scope dispose) абортит активную мутацию', async () => {
    const signals: AbortSignal[] = [];
    const mutator = vi.fn<MutationMutator<string, number>>((_vars, signal) => {
      signals.push(signal);
      return new Promise<string>(() => undefined);
    });

    const wrapper = mountMutation(mutator);
    await wrapper.get('[data-testid="run"]').trigger('click');
    expect(signals[0]?.aborted).toBe(false);

    wrapper.unmount();

    expect(signals[0]?.aborted).toBe(true);
  });
});
