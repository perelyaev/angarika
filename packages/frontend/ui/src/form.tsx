import * as React from 'react';
import { cn } from './cn.js';

interface FormFieldContextValue {
  id: string;
  errorId: string;
  descriptionId: string;
  invalid: boolean;
  hasDescription: boolean;
  hasError: boolean;
  register: (kind: 'description' | 'error', present: boolean) => void;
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
  const [linked, setLinked] = React.useState({ description: false, error: false });
  const register = React.useCallback((kind: 'description' | 'error', present: boolean) => {
    setLinked((current) => (current[kind] === present ? current : { ...current, [kind]: present }));
  }, []);
  const value = React.useMemo(
    () => ({
      id,
      errorId: `${id}-error`,
      descriptionId: `${id}-description`,
      invalid,
      hasDescription: linked.description,
      hasError: linked.error,
      register,
    }),
    [id, invalid, linked, register],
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
  const { descriptionId, register } = useFormFieldContext();
  React.useEffect(() => {
    register('description', true);
    return () => {
      register('description', false);
    };
  }, [register]);

  return <p id={descriptionId} className={cn('ui-form__description', className)} {...props} />;
}

export function FormMessage({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>): React.ReactElement | null {
  const { errorId, invalid, register } = useFormFieldContext();
  const visible = invalid || (children !== undefined && children !== null && children !== false);

  React.useEffect(() => {
    if (!visible) return undefined;
    register('error', true);
    return () => {
      register('error', false);
    };
  }, [visible, register]);

  if (!visible) return null;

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

export interface FormControlProps extends React.AriaAttributes {
  children: React.ReactElement<Record<string, unknown>>;
}

export const FormControl = React.forwardRef<HTMLElement, FormControlProps>(function FormControl(
  { children, ...props },
  ref,
) {
  const { id, errorId, descriptionId, invalid, hasDescription, hasError } = useFormFieldContext();
  const childDescribedBy = children.props['aria-describedby'];
  const merged = [
    ...(typeof childDescribedBy === 'string' ? [childDescribedBy] : []),
    ...(typeof props['aria-describedby'] === 'string' ? [props['aria-describedby']] : []),
    ...(hasDescription ? [descriptionId] : []),
    ...(hasError ? [errorId] : []),
  ];
  const describedBy = [...new Set(merged.filter((value) => value !== ''))].join(' ') || undefined;
  const ariaInvalid = props['aria-invalid'] ?? (invalid || undefined);

  return React.cloneElement(children, {
    ...props,
    id,
    ref,
    'aria-invalid': ariaInvalid,
    'aria-describedby': describedBy,
  });
});
