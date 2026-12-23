import * as React from 'react';
import { cn } from './cn.js';

interface DropdownContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  triggerRef: React.MutableRefObject<HTMLButtonElement | null>;
  contentRef: React.MutableRefObject<HTMLDivElement | null>;
  menuId: string;
}

const DropdownContext = React.createContext<DropdownContextValue | null>(null);

function useDropdownContext(): DropdownContextValue {
  const context = React.useContext(DropdownContext);
  if (context === null) throw new Error('Dropdown-компоненты должны быть внутри <DropdownMenu>');
  return context;
}

export interface DropdownMenuProps {
  children?: React.ReactNode;
}

export function DropdownMenu({ children }: DropdownMenuProps): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement>(
    null,
  ) as React.MutableRefObject<HTMLButtonElement | null>;
  const contentRef = React.useRef<HTMLDivElement>(
    null,
  ) as React.MutableRefObject<HTMLDivElement | null>;
  const menuId = React.useId();

  const value = React.useMemo(
    () => ({ open, setOpen, triggerRef, contentRef, menuId }),
    [open, menuId],
  );

  return <DropdownContext.Provider value={value}>{children}</DropdownContext.Provider>;
}

export const DropdownMenuTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(function DropdownMenuTrigger({ onClick, type = 'button', ...props }, ref) {
  const { open, setOpen, triggerRef, menuId } = useDropdownContext();

  return (
    <button
      ref={(node) => {
        triggerRef.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref !== null) ref.current = node;
      }}
      type={type}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) setOpen(!open);
      }}
      {...props}
    />
  );
});

export const DropdownMenuContent = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(function DropdownMenuContent({ className, children, onKeyDown, ...props }, ref) {
  const { open, setOpen, triggerRef, contentRef, menuId } = useDropdownContext();

  const setContentRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref !== null) ref.current = node;
    },
    [ref],
  );

  const close = React.useCallback(
    (focusTrigger: boolean) => {
      setOpen(false);
      if (focusTrigger) triggerRef.current?.focus();
    },
    [setOpen, triggerRef],
  );

  React.useEffect(() => {
    if (!open) return;

    const items = (): HTMLElement[] =>
      Array.from(
        contentRef.current?.querySelectorAll<HTMLElement>(
          '[role="menuitem"]:not([aria-disabled="true"])',
        ) ?? [],
      ).filter((item) => item.tabIndex !== -1 || item.hasAttribute('data-focusable'));

    items()[0]?.focus();

    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (
        target !== null &&
        !contentRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        close(false);
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, contentRef, triggerRef, close]);

  if (!open) return null;

  return (
    <div
      ref={setContentRef}
      id={menuId}
      role="menu"
      tabIndex={-1}
      className={cn('ui-dropdown__content', className)}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;

        const elements = Array.from(
          contentRef.current?.querySelectorAll<HTMLElement>(
            '[role="menuitem"]:not([aria-disabled="true"])',
          ) ?? [],
        );
        const index = elements.indexOf(document.activeElement as HTMLElement);

        switch (event.key) {
          case 'Escape':
            event.preventDefault();
            close(true);
            break;
          case 'ArrowDown':
            event.preventDefault();
            elements[(index + 1) % elements.length]?.focus();
            break;
          case 'ArrowUp':
            event.preventDefault();
            elements[(index - 1 + elements.length) % elements.length]?.focus();
            break;
          case 'Home':
            event.preventDefault();
            elements[0]?.focus();
            break;
          case 'End':
            event.preventDefault();
            elements[elements.length - 1]?.focus();
            break;
          case 'Tab':
            close(false);
            break;
          default:
            break;
        }
      }}
      {...props}
    >
      {children}
    </div>
  );
});

export const DropdownMenuItem = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { inset?: boolean }
>(function DropdownMenuItem({ className, inset = false, onClick, type = 'button', ...props }, ref) {
  const { setOpen } = useDropdownContext();

  return (
    <button
      ref={ref}
      type={type}
      role="menuitem"
      tabIndex={-1}
      data-focusable=""
      className={cn('ui-dropdown__item', inset && 'ui-dropdown__item--inset', className)}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) setOpen(false);
      }}
      {...props}
    />
  );
});

export function DropdownMenuLabel({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.ReactElement {
  return <div className={cn('ui-dropdown__label', className)} {...props} />;
}

export function DropdownMenuSeparator({
  className,
  ...props
}: React.HTMLAttributes<HTMLHRElement>): React.ReactElement {
  return <hr className={cn('ui-dropdown__separator', className)} {...props} />;
}
