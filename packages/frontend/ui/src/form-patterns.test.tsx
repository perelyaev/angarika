import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FormControl, FormDescription, FormField, FormLabel, FormMessage } from './form.js';
import { Input } from './input.js';

afterEach(cleanup);

describe('Form', () => {
  it('связывает label, control и сообщение об ошибке', () => {
    render(
      <FormField invalid>
        <FormLabel>Email</FormLabel>
        <FormControl>
          <Input />
        </FormControl>
        <FormDescription>Рабочая почта</FormDescription>
        <FormMessage>Обязательное поле</FormMessage>
      </FormField>,
    );

    const input = screen.getByLabelText('Email');
    expect(input.id).toContain('field-');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(
      `${input.id}-description ${input.id}-error`,
    );
    expect(screen.getByRole('alert').textContent).toBe('Обязательное поле');
  });

  it('без ошибки описывается description, а message не рендерится', () => {
    render(
      <FormField>
        <FormLabel>Email</FormLabel>
        <FormControl>
          <Input />
        </FormControl>
        <FormDescription>Рабочая почта</FormDescription>
        <FormMessage />
      </FormField>,
    );

    const input = screen.getByLabelText('Email');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.getAttribute('aria-describedby')).toBe(`${input.id}-description`);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('без description и message не выставляет висячий aria-describedby', () => {
    render(
      <FormField>
        <FormLabel>Email</FormLabel>
        <FormControl>
          <Input />
        </FormControl>
        <FormMessage />
      </FormField>,
    );

    expect(screen.getByLabelText('Email').getAttribute('aria-describedby')).toBeNull();
  });

  it('сохраняет внешний aria-describedby ребёнка и FormControl', () => {
    render(
      <>
        <p id="external-help">Help</p>
        <FormField>
          <FormLabel>Email</FormLabel>
          <FormControl aria-describedby="own-help">
            <Input aria-describedby="external-help" />
          </FormControl>
        </FormField>
      </>,
    );

    const describedBy = screen.getByLabelText('Email').getAttribute('aria-describedby');
    expect(describedBy).toContain('external-help');
    expect(describedBy).toContain('own-help');
  });

  it('уважает явный aria-invalid на FormControl', () => {
    render(
      <FormField>
        <FormLabel>Email</FormLabel>
        <FormControl aria-invalid>
          <Input />
        </FormControl>
      </FormField>,
    );

    expect(screen.getByLabelText('Email').getAttribute('aria-invalid')).toBe('true');
  });
});
