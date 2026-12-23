import * as React from 'react';
import { cn } from './cn.js';

interface FormFieldContextValue {
  id: string;
  errorId: string;
  descriptionId: string;
  invalid: boolean;
}

const FormFieldContext = React.createContext<FormFieldContextValue | null>(null);

function useFormFieldContext(): FormFieldContextValue {
  const context = React.useContext(FormFieldContext);
  if (context === null) throw new Error('Form-компоненты должны быть внутри <FormField>');
  return context;
}

export interface FormFieldProps extends React.HTMLAttributes<HTMLDivElement> {
  invalid?: boolean;
  id?: string;
}

export function FormField({
  invalid = false,
  id: idProp,
  className,
  children,
  ...props
}: FormFieldProps): React.ReactElement {
  const generated = React.useId();
  const id = idProp ?? `field-${generated}`;
  const value = React.useMemo(
    () => ({
      id,
      errorId: `${id}-error`,
      descriptionId: `${id}-description`,
      invalid,
    }),
    [id, invalid],
  );

  return (
    <FormFieldContext.Provider value={value}>
      <div
        className={cn('ui-form__field', className)}
        data-invalid={invalid || undefined}
        {...props}
      >
        {children}
      </div>
    </FormFieldContext.Provider>
  );
}

export const FormLabel = React.forwardRef<
  HTMLLabelElement,
  React.LabelHTMLAttributes<HTMLLabelElement>
>(function FormLabel({ className, ...props }, ref) {
  const { id, invalid } = useFormFieldContext();
  return (
    <label
      ref={ref}
      htmlFor={id}
      className={cn('ui-form__label', className)}
      data-invalid={invalid || undefined}
      {...props}
    />
  );
});

export function FormDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>): React.ReactElement {
  const { descriptionId } = useFormFieldContext();
  return <p id={descriptionId} className={cn('ui-form__description', className)} {...props} />;
}

export function FormMessage({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>): React.ReactElement | null {
  const { errorId, invalid } = useFormFieldContext();
  if (!invalid && (children === undefined || children === null || children === false)) return null;

  return (
    <p
      id={errorId}
      role="alert"
      className={cn('ui-form__message', className)}
      data-invalid={invalid || undefined}
      {...props}
    >
      {children}
    </p>
  );
}

export interface FormControlProps {
  children: React.ReactElement<Record<string, unknown>>;
}

export const FormControl = React.forwardRef<HTMLElement, FormControlProps>(function FormControl(
  { children },
  ref,
) {
  const { id, errorId, descriptionId, invalid } = useFormFieldContext();

  return React.cloneElement(children, {
    id,
    ref,
    'aria-invalid': invalid || undefined,
    'aria-describedby': invalid ? errorId : descriptionId,
  });
});
