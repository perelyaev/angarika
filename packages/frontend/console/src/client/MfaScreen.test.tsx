// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MfaScreen } from './MfaScreen.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('MfaScreen', () => {
  it('отправляет код и сообщает об ошибке сервера', async () => {
    const onSubmit = vi
      .fn<(code: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('Неверный код подтверждения'))
      .mockResolvedValueOnce(undefined);
    render(
      <MfaScreen
        expiresAt="2026-12-24T00:05:00.000Z"
        onSubmit={onSubmit}
        onCancel={() => undefined}
      />,
    );

    const input = screen.getByLabelText('Код подтверждения');
    fireEvent.change(input, { target: { value: ' 123456 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }));

    expect(await screen.findByText('Неверный код подтверждения')).toBeTruthy();
    expect(onSubmit).toHaveBeenCalledWith('123456');

    fireEvent.change(input, { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(2);
    });
    expect(onSubmit).toHaveBeenLastCalledWith('654321');
  });

  it('возвращает назад по кнопке и показывает срок действия кода', () => {
    const onCancel = vi.fn();
    render(
      <MfaScreen
        expiresAt="2026-12-24T00:05:00.000Z"
        onSubmit={() => Promise.resolve()}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByText(/Код действует до/u)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
