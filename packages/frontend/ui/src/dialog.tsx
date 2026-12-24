import * as React from 'react';
import { cn } from './cn.js';

interface DialogContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  titleId: string;
  descriptionId: string;
  hasTitle: boolean;
  hasDescription: boolean;
  registerTitle: (present: boolean) => void;
  registerDescription: (present: boolean) => void;
}

const DialogContext = React.createContext<DialogContextValue | null>(null);

function useDialogContext(): DialogContextValue {
  const context = React.useContext(DialogContext);
  if (context === null) throw new Error('Dialog-компоненты должны быть внутри <Dialog>');
  return context;
}

export interface DialogProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: React.ReactNode;
}

export function Dialog({
  open: controlled,
  defaultOpen = false,
  onOpenChange,
  children,
}: DialogProps): React.ReactElement {
  const [uncontrolled, setUncontrolled] = React.useState(defaultOpen);
  const open = controlled ?? uncontrolled;
  const openRef = React.useRef(open);
  openRef.current = open;
  const generatedId = React.useId();
  const titleId = `${generatedId}-title`;
  const descriptionId = `${generatedId}-description`;
  const [hasTitle, setHasTitle] = React.useState(false);
  const [hasDescription, setHasDescription] = React.useState(false);

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (next === openRef.current) return;
      openRef.current = next;
      if (controlled === undefined) setUncontrolled(next);
      onOpenChange?.(next);
    },
    [controlled, onOpenChange],
  );

  const registerTitle = React.useCallback((present: boolean) => {
    setHasTitle(present);
  }, []);
  const registerDescription = React.useCallback((present: boolean) => {
    setHasDescription(present);
  }, []);

  const value = React.useMemo(
    () => ({
      open,
      setOpen,
      titleId,
      descriptionId,
      hasTitle,
      hasDescription,
      registerTitle,
      registerDescription,
    }),
    [
      open,
      setOpen,
      titleId,
      descriptionId,
      hasTitle,
      hasDescription,
      registerTitle,
      registerDescription,
    ],
  );

  return <DialogContext.Provider value={value}>{children}</DialogContext.Provider>;
}

export const DialogTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(function DialogTrigger({ onClick, type = 'button', ...props }, ref) {
  const { open, setOpen } = useDialogContext();

  return (
    <button
      ref={ref}
      type={type}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) setOpen(true);
      }}
      {...props}
    />
  );
});

export const DialogContent = React.forwardRef<
  HTMLDialogElement,
  React.DialogHTMLAttributes<HTMLDialogElement>
>(function DialogContent({ className, children, onCancel, onClose, onClick, ...props }, ref) {
  const { open, setOpen, titleId, descriptionId, hasTitle, hasDescription } = useDialogContext();
  const innerRef = React.useRef<HTMLDialogElement | null>(null);

  const setDialogRef = React.useCallback(
    (node: HTMLDialogElement | null) => {
      innerRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref !== null) ref.current = node;
    },
    [ref],
  );

  React.useEffect(() => {
    const dialog = innerRef.current;
    if (dialog === null) return;

    if (open && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }, [open]);

  return (
    <dialog
      ref={setDialogRef}
      className={cn('ui-dialog', className)}
      aria-labelledby={hasTitle ? titleId : undefined}
      aria-describedby={hasDescription ? descriptionId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        setOpen(false);
        onCancel?.(event);
      }}
      onClose={(event) => {
        setOpen(false);
        onClose?.(event);
      }}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && event.target === event.currentTarget) setOpen(false);
      }}
      {...props}
    >
      <div className="ui-dialog__panel">{children}</div>
    </dialog>
  );
});

export function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.ReactElement {
  return <div className={cn('ui-dialog__header', className)} {...props} />;
}

export function DialogFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.ReactElement {
  return <div className={cn('ui-dialog__footer', className)} {...props} />;
}

export function DialogTitle({
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>): React.ReactElement {
  const { titleId, registerTitle } = useDialogContext();
  React.useEffect(() => {
    registerTitle(true);
    return () => {
      registerTitle(false);
    };
  }, [registerTitle]);

  return <h2 id={titleId} className={cn('ui-dialog__title', className)} {...props} />;
}

export function DialogDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>): React.ReactElement {
  const { descriptionId, registerDescription } = useDialogContext();
  React.useEffect(() => {
    registerDescription(true);
    return () => {
      registerDescription(false);
    };
  }, [registerDescription]);

  return <p id={descriptionId} className={cn('ui-dialog__description', className)} {...props} />;
}

export const DialogClose = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(function DialogClose({ onClick, type = 'button', ...props }, ref) {
  const { setOpen } = useDialogContext();

  return (
    <button
      ref={ref}
      type={type}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) setOpen(false);
      }}
      {...props}
    />
  );
});
