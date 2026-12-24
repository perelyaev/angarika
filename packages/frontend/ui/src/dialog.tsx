import * as React from 'react';
import { cn } from './cn.js';

interface DialogContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  titleId: string;
  descriptionId: string;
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
  const generatedId = React.useId();
  const titleId = `${generatedId}-title`;
  const descriptionId = `${generatedId}-description`;

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (controlled === undefined) setUncontrolled(next);
      onOpenChange?.(next);
    },
    [controlled, onOpenChange],
  );

  const value = React.useMemo(
    () => ({
      open,
      setOpen,
      titleId,
      descriptionId,
    }),
    [open, setOpen, titleId, descriptionId],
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
>(function DialogContent(
  {
    className,
    children,
    onCancel,
    onClose,
    onClick,
    'aria-labelledby': ariaLabelledBy,
    'aria-describedby': ariaDescribedBy,
    ...props
  },
  ref,
) {
  const { open, setOpen } = useDialogContext();
  const innerRef = React.useRef<HTMLDialogElement | null>(null);
  const closingRef = React.useRef(false);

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
      closingRef.current = false;
      // Дети уже в DOM: связываем aria до showModal, чтобы диалог открылся
      // с доступным именем, а не с висячими id.
      const title = dialog.querySelector<HTMLElement>('.ui-dialog__title');
      const description = dialog.querySelector<HTMLElement>('.ui-dialog__description');
      if (ariaLabelledBy === undefined) {
        if (title?.id !== undefined && title.id !== '')
          dialog.setAttribute('aria-labelledby', title.id);
        else dialog.removeAttribute('aria-labelledby');
      }
      if (ariaDescribedBy === undefined) {
        if (description?.id !== undefined && description.id !== '')
          dialog.setAttribute('aria-describedby', description.id);
        else dialog.removeAttribute('aria-describedby');
      }

      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    } else if (!open && dialog.open) {
      closingRef.current = true;
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
    return undefined;
  }, [open, ariaLabelledBy, ariaDescribedBy]);

  return (
    <dialog
      ref={setDialogRef}
      className={cn('ui-dialog', className)}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      onCancel={(event) => {
        event.preventDefault();
        setOpen(false);
        onCancel?.(event);
      }}
      onClose={(event) => {
        // close() из effect уже сообщил наружу через onOpenChange; не дублируем.
        if (closingRef.current) closingRef.current = false;
        else setOpen(false);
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
  const { titleId } = useDialogContext();
  return <h2 id={titleId} className={cn('ui-dialog__title', className)} {...props} />;
}

export function DialogDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>): React.ReactElement {
  const { descriptionId } = useDialogContext();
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
