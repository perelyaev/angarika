import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Alert, AlertDescription, AlertTitle } from './alert.js';
import { Spinner } from './spinner.js';

afterEach(cleanup);

describe('Alert', () => {
  it('имеет role="alert" и вариант error', () => {
    render(
      <Alert variant="error">
        <AlertTitle>Ошибка</AlertTitle>
        <AlertDescription>Повторите позже</AlertDescription>
      </Alert>,
    );

    const alert = screen.getByRole('alert');
    expect(alert.className).toBe('ui-alert ui-alert--error');
    expect(screen.getByText('Ошибка').className).toBe('ui-alert-title');
    expect(screen.getByText('Повторите позже').className).toBe('ui-alert-description');
  });

  it('по умолчанию variant="info"', () => {
    render(<Alert>Info</Alert>);
    expect(screen.getByRole('alert').className).toBe('ui-alert ui-alert--info');
  });
});

describe('Spinner', () => {
  it('по умолчанию role="status" и aria-label «Загрузка»', () => {
    render(<Spinner />);
    expect(screen.getByRole('status').getAttribute('aria-label')).toBe('Загрузка');
  });

  it('принимает свой label и className', () => {
    render(<Spinner label="Сохраняем" className="custom" />);
    const spinner = screen.getByRole('status');

    expect(spinner.getAttribute('aria-label')).toBe('Сохраняем');
    expect(spinner.className).toBe('ui-spinner custom');
  });
});
