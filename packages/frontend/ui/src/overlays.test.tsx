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

function DialogHarness({
  onOpenChange,
}: {
  onOpenChange?: (open: boolean) => void;
}): React.ReactElement {
  const [open, setOpen] = React.useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange?.(next);
        setOpen(next);
      }}
    >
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

  it('onOpenChange не дублируется при закрытии через close()', () => {
    const onOpenChange = vi.fn();
    render(<DialogHarness onOpenChange={onOpenChange} />);

    fireEvent.click(screen.getByText('Open'));
    fireEvent.click(screen.getByText('Close'));

    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
  });

  it('не выставляет aria-* на отсутствующие title/description', () => {
    const { container } = render(
      <Dialog open>
        <DialogContent>
          <button type="button">OK</button>
        </DialogContent>
      </Dialog>,
    );

    const dialog = container.querySelector('dialog');
    if (dialog === null) throw new Error('нет <dialog>');
    expect(dialog.getAttribute('aria-labelledby')).toBeNull();
    expect(dialog.getAttribute('aria-describedby')).toBeNull();
  });

  it('controlled-refusal: повторный запрос не теряется', () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog open={false} onOpenChange={onOpenChange}>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
        </DialogContent>
      </Dialog>,
    );

    fireEvent.click(screen.getByText('Open'));
    fireEvent.click(screen.getByText('Open'));

    expect(onOpenChange.mock.calls).toEqual([[true], [true]]);
  });

  it('showModal видит aria-связи уже на открытии', async () => {
    const captured: (string | null)[] = [];
    const showModal = vi
      .spyOn(HTMLDialogElement.prototype, 'showModal')
      .mockImplementation(function (this: HTMLDialogElement) {
        captured.push(this.getAttribute('aria-labelledby'), this.getAttribute('aria-describedby'));
        this.setAttribute('open', '');
      });

    try {
      render(
        <Dialog open>
          <DialogContent>
            <DialogTitle>Title</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>,
      );

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(captured).toHaveLength(2);
      expect(captured[0]).toBe(screen.getByText('Title').id);
      expect(captured[1]).toBe(screen.getByText('Description').id);
    } finally {
      showModal.mockRestore();
    }
  });

  it('явные aria-props не перетираются автоматическими', () => {
    const { container } = render(
      <Dialog open>
        <DialogContent aria-labelledby="ext-label" aria-describedby="ext-description">
          <h2 id="ext-label">External</h2>
          <DialogDescription>Auto</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    const dialog = container.querySelector('dialog');
    if (dialog === null) throw new Error('нет <dialog>');
    expect(dialog.getAttribute('aria-labelledby')).toBe('ext-label');
    expect(dialog.getAttribute('aria-describedby')).toBe('ext-description');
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
    expect(document.activeElement).toBe(screen.getByText('Menu'));
  });

  it('Esc закрывает и возвращает фокус на trigger', () => {
    render(<DropdownHarness onSelect={() => undefined} />);
    const trigger = screen.getByText('Menu');

    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('пользовательский id trigger не ломает aria-labelledby меню', () => {
    render(
      <DropdownMenu>
        <DropdownMenuTrigger id="my-trigger">Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Edit</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    fireEvent.click(screen.getByText('Menu'));
    const menu = screen.getByRole('menu');
    expect(menu.getAttribute('aria-labelledby')).toBe('my-trigger');
    expect(document.getElementById('my-trigger')).toBe(screen.getByText('Menu'));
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

  it('пауза на hover и focus продлевает жизнь тоста', () => {
    vi.useFakeTimers();

    try {
      render(
        <ToastProvider>
          <ToastHarness />
        </ToastProvider>,
      );

      fireEvent.click(screen.getByText('Show'));
      act(() => {
        vi.advanceTimersByTime(3_000);
      });

      const toast = screen.getByRole('status');
      fireEvent.mouseEnter(toast);
      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      expect(screen.getByText('Saved')).toBeTruthy();

      fireEvent.mouseLeave(toast);
      act(() => {
        vi.advanceTimersByTime(1_999);
      });
      expect(screen.getByText('Saved')).toBeTruthy();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.queryByText('Saved')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('mouseleave не снимает паузу, пока фокус внутри тоста', () => {
    vi.useFakeTimers();

    try {
      render(
        <ToastProvider>
          <ToastHarness />
        </ToastProvider>,
      );

      fireEvent.click(screen.getByText('Show'));
      const toast = screen.getByRole('status');
      const close = screen.getByLabelText('Dismiss notification');

      fireEvent.mouseEnter(toast);
      fireEvent.focus(close);
      fireEvent.mouseLeave(toast);

      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      expect(screen.getByText('Saved')).toBeTruthy();

      fireEvent.blur(close);
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.queryByText('Saved')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
