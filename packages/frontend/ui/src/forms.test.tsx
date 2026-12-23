import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Input } from './input.js';
import { Label } from './label.js';
import { Textarea } from './textarea.js';

afterEach(cleanup);

describe('Input', () => {
  it('по умолчанию type="text" и класс ui-input', () => {
    render(<Input placeholder="Email" />);
    const input = screen.getByPlaceholderText<HTMLInputElement>('Email');

    expect(input.getAttribute('type')).toBe('text');
    expect(input.className).toBe('ui-input');
  });

  it('принимает type, aria-* и className', () => {
    render(<Input type="email" aria-invalid="true" className="extra" placeholder="Mail" />);
    const input = screen.getByPlaceholderText('Mail');

    expect(input.getAttribute('type')).toBe('email');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.className).toBe('ui-input extra');
  });

  it('пробрасывает ref', () => {
    const ref = React.createRef<HTMLInputElement>();
    render(<Input ref={ref} />);

    expect(ref.current).toBeInstanceOf(HTMLInputElement);
  });
});

describe('Textarea', () => {
  it('рендерит textarea с классом ui-textarea и placeholder', () => {
    render(<Textarea placeholder="Message" />);
    const textarea = screen.getByPlaceholderText<HTMLTextAreaElement>('Message');

    expect(textarea.tagName).toBe('TEXTAREA');
    expect(textarea.className).toBe('ui-textarea');
  });

  it('пробрасывает ref', () => {
    const ref = React.createRef<HTMLTextAreaElement>();
    render(<Textarea ref={ref} />);

    expect(ref.current).toBeInstanceOf(HTMLTextAreaElement);
  });
});

describe('Label', () => {
  it('связывает текст с полем через htmlFor', () => {
    render(<Label htmlFor="email">Email</Label>);
    const label = screen.getByText('Email');

    expect(label.tagName).toBe('LABEL');
    expect(label.getAttribute('for')).toBe('email');
    expect(label.className).toBe('ui-label');
  });

  it('пробрасывает ref', () => {
    const ref = React.createRef<HTMLLabelElement>();
    render(<Label ref={ref}>Ref</Label>);

    expect(ref.current).toBeInstanceOf(HTMLLabelElement);
  });
});
