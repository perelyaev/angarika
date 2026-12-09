import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMutation, type MutationMutator } from './index.js';

afterEach(cleanup);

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

function MutationView({ mutator }: { readonly mutator: MutationMutator<string, number> }) {
  const mutation = useMutation(mutator);

  return (
    <div>
      <span data-testid="pending">{String(mutation.isPending)}</span>
      <span data-testid="data">{mutation.data ?? 'none'}</span>
      <span data-testid="error">
        {mutation.error instanceof Error ? mutation.error.message : 'none'}
      </span>
      <button
        type="button"
        onClick={() => {
          void mutation.mutate(7);
        }}
      >
        run
      </button>
      <button type="button" onClick={mutation.reset}>
        reset
      </button>
    </div>
  );
}

describe('useMutation', () => {
  it('mutate: pending → data', async () => {
    const deferred = createDeferred<string>();
    const mutator = vi.fn<MutationMutator<string, number>>((vars, signal) => {
      expect(vars).toBe(7);
      expect(signal.aborted).toBe(false);
      return deferred.promise;
    });

    render(<MutationView mutator={mutator} />);
    expect(screen.getByTestId('pending').textContent).toBe('false');

    fireEvent.click(screen.getByText('run'));
    expect(screen.getByTestId('pending').textContent).toBe('true');

    await act(async () => {
      deferred.resolve('done');
      await deferred.promise;
    });

    expect(screen.getByTestId('data').textContent).toBe('done');
    expect(screen.getByTestId('pending').textContent).toBe('false');
    expect(mutator).toHaveBeenCalledTimes(1);
  });

  it('error: сообщение и pending снят', async () => {
    const mutator = vi.fn<MutationMutator<string, number>>(() =>
      Promise.reject(new Error('mutation failed')),
    );

    render(<MutationView mutator={mutator} />);
    fireEvent.click(screen.getByText('run'));

    await waitFor(() => {
      expect(screen.getByTestId('error').textContent).toBe('mutation failed');
    });
    expect(screen.getByTestId('pending').textContent).toBe('false');
  });

  it('reset очищает data/error/pending', async () => {
    const mutator = vi.fn<MutationMutator<string, number>>(() => Promise.resolve('done'));

    render(<MutationView mutator={mutator} />);
    fireEvent.click(screen.getByText('run'));

    await waitFor(() => {
      expect(screen.getByTestId('data').textContent).toBe('done');
    });

    fireEvent.click(screen.getByText('reset'));

    expect(screen.getByTestId('data').textContent).toBe('none');
    expect(screen.getByTestId('error').textContent).toBe('none');
    expect(screen.getByTestId('pending').textContent).toBe('false');
  });

  it('unmount абортит активную мутацию', () => {
    const signals: AbortSignal[] = [];
    const mutator = vi.fn<MutationMutator<string, number>>((_vars, signal) => {
      signals.push(signal);
      return new Promise<string>(() => undefined);
    });

    const { unmount } = render(<MutationView mutator={mutator} />);
    fireEvent.click(screen.getByText('run'));
    expect(signals[0]?.aborted).toBe(false);

    unmount();

    expect(signals[0]?.aborted).toBe(true);
  });
});

describe('useMutation после unmount', () => {
  it('mutate не запускает запрос после размонтирования', async () => {
    const mutator = vi.fn(() => Promise.resolve('ok'));
    const { result, unmount } = renderHook(() => useMutation(mutator));
    unmount();

    await expect(result.current.mutate(7)).resolves.toBeUndefined();
    expect(mutator).not.toHaveBeenCalled();
  });
});
