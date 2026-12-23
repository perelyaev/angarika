import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Button } from './button.js';

afterEach(cleanup);

describe('Button', () => {
  it('по умолчанию рендерит type="button" с primary/md', () => {
    render(<Button>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });

    expect(button.getAttribute('type')).toBe('button');
    expect(button.className).toBe('ui-button ui-button--primary ui-button--md');
  });

  it('применяет вариант, размер и дополнительный className', () => {
    render(
      <Button variant="outline" size="sm" className="extra">
        Send
      </Button>,
    );

    const button = screen.getByRole('button', { name: 'Send' });
    expect(button.className).toBe('ui-button ui-button--outline ui-button--sm extra');
  });

  it('сохраняет type="submit" и disabled', () => {
    render(
      <Button type="submit" disabled>
        Go
      </Button>,
    );

    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Go' });
    expect(button.getAttribute('type')).toBe('submit');
    expect(button.disabled).toBe(true);
  });

  it('пробрасывает ref на DOM-элемент', () => {
    const ref = React.createRef<HTMLButtonElement>();
    render(<Button ref={ref}>Ref</Button>);

    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
  });
});
