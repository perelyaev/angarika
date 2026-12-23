import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Badge } from './badge.js';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from './card.js';
import { Separator } from './separator.js';
import { Skeleton } from './skeleton.js';

afterEach(cleanup);

describe('Card', () => {
  it('собирает карточку из семантических частей', () => {
    render(
      <Card className="custom">
        <CardHeader>
          <CardTitle>Title</CardTitle>
          <CardDescription>Description</CardDescription>
        </CardHeader>
        <CardContent>Body</CardContent>
        <CardFooter>Footer</CardFooter>
      </Card>,
    );

    const card = screen.getByText('Body').closest<HTMLElement>('.ui-card');
    expect(card?.className).toBe('ui-card custom');
    expect(screen.getByText('Title').className).toBe('ui-card-title');
    expect(screen.getByText('Title').tagName).toBe('H3');
    expect(screen.getByText('Description').className).toBe('ui-card-description');
    expect(screen.getByText('Body').className).toBe('ui-card-content');
    expect(screen.getByText('Footer').className).toBe('ui-card-footer');
  });
});

describe('Badge', () => {
  it('по умолчанию default и принимает вариант', () => {
    render(
      <>
        <Badge>New</Badge>
        <Badge variant="success">OK</Badge>
      </>,
    );

    expect(screen.getByText('New').className).toBe('ui-badge ui-badge--default');
    expect(screen.getByText('OK').className).toBe('ui-badge ui-badge--success');
  });
});

describe('Separator', () => {
  it('по умолчанию горизонтальный hr с role="separator"', () => {
    render(<Separator />);
    const separator = screen.getByRole('separator');

    expect(separator.tagName).toBe('HR');
    expect(separator.getAttribute('aria-orientation')).toBe('horizontal');
  });

  it('поддерживает вертикальную ориентацию', () => {
    render(<Separator orientation="vertical" className="custom" />);
    const separator = screen.getByRole('separator');

    expect(separator.getAttribute('aria-orientation')).toBe('vertical');
    expect(separator.className).toBe('ui-separator ui-separator--vertical custom');
  });
});

describe('Skeleton', () => {
  it('скрыт от скринридеров и имеет класс ui-skeleton', () => {
    const { container } = render(<Skeleton />);
    const skeleton = container.firstElementChild as HTMLElement;

    expect(skeleton.getAttribute('aria-hidden')).toBe('true');
    expect(skeleton.className).toBe('ui-skeleton');
  });
});
