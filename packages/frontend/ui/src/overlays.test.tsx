import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from './dialog.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './dropdown.js';
import { ToastProvider, useToast } from './toast.js';

afterEach(cleanup);

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    },
  });
});

function DialogHarness(): React.ReactElement {
  const [open, setOpen] = React.useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger>Open</DialogTrigger>
      <DialogContent>
        <DialogTitle>Title</DialogTitle>
        <DialogDescription>Description</DialogDescription>
        <DialogClose>Close</DialogClose>
      </DialogContent>
    </Dialog>
  );
}

describe('Dialog', () => {
  it('открывается, связывает title/description и закрывается', () => {
    const { container } = render(<DialogHarness />);
    const dialog = container.querySelector('dialog');
    if (dialog === null) throw new Error('нет <dialog>');

    expect(dialog.open).toBe(false);
    fireEvent.click(screen.getByText('Open'));
    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute('aria-labelledby')).toBe(screen.getByText('Title').id);
    expect(dialog.getAttribute('aria-describedby')).toBe(screen.getByText('Description').id);

    fireEvent.click(screen.getByText('Close'));
    expect(dialog.open).toBe(false);
  });

  it('Esc (cancel) закрывает и не даёт браузеру закрыть дважды', () => {
    const { container } = render(<DialogHarness />);
    fireEvent.click(screen.getByText('Open'));
    const dialog = container.querySelector('dialog');
    if (dialog === null) throw new Error('нет <dialog>');

    const event = new Event('cancel', { cancelable: true, bubbles: true });
    fireEvent(dialog, event);

    expect(event.defaultPrevented).toBe(true);
    expect(dialog.open).toBe(false);
  });
});

function DropdownHarness({ onSelect }: { onSelect: () => void }): React.ReactElement {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onClick={onSelect}>Edit</DropdownMenuItem>
        <DropdownMenuItem>Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

describe('DropdownMenu', () => {
  it('открывает меню, выбирает пункт и закрывает', () => {
    const onSelect = vi.fn();
    render(<DropdownHarness onSelect={onSelect} />);

    fireEvent.click(screen.getByText('Menu'));
    expect(screen.getByRole('menu')).toBeTruthy();

    fireEvent.click(screen.getByText('Edit'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Esc закрывает и возвращает фокус на trigger', () => {
    render(<DropdownHarness onSelect={() => undefined} />);
    const trigger = screen.getByText('Menu');

    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

function ToastHarness(): React.ReactElement {
  const { toast } = useToast();

  return (
    <button
      type="button"
      onClick={() => {
        toast({ title: 'Saved' });
      }}
    >
      Show
    </button>
  );
}

describe('Toast', () => {
  it('показывает уведомление и убирает его по таймеру', () => {
    vi.useFakeTimers();

    try {
      render(
        <ToastProvider>
          <ToastHarness />
        </ToastProvider>,
      );

      fireEvent.click(screen.getByText('Show'));
      expect(screen.getByText('Saved')).toBeTruthy();

      act(() => {
        vi.advanceTimersByTime(5_000);
      });

      expect(screen.queryByText('Saved')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
