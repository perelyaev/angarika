/**
 * Шаблоны UI-кита для `angarika add ui`.
 *
 * Модель shadcn: компоненты копируются в проект и принадлежат ему. Никаких
 * runtime-зависимостей, кроме React из `web/`: стили — CSS-переменные и
 * обычные классы, поведение — нативные HTML-элементы и React-хуки.
 */

/** Каталог UI-кита внутри web-пакета. */
export const UI_DIR = 'web/src/components/ui';

const CN = `/** Склейка классов без внешних зависимостей (замена clsx). */
export function cn(...parts: readonly (string | false | null | undefined)[]): string {
  return parts.filter((part): part is string => typeof part === 'string' && part !== '').join(' ');
}
`;

const CSS = `/*
 * Токены и классы Angarika UI.
 *
 * Стиль — shadcn: компоненты читают CSS-переменные, поэтому тему можно менять
 * в одном месте. Тёмная тема включается классом .dark или [data-theme="dark"]
 * на <html>. Дополнительных зависимостей (Tailwind, Radix, CVA) нет.
 */

:root {
  --ui-font: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
  --ui-radius: 0.5rem;
  --ui-radius-sm: 0.375rem;
  --ui-ring: rgba(15, 23, 42, 0.18);

  --ui-background: #ffffff;
  --ui-foreground: #0f172a;
  --ui-card: #ffffff;
  --ui-card-foreground: #0f172a;
  --ui-muted: #f1f5f9;
  --ui-muted-foreground: #64748b;
  --ui-border: #e2e8f0;
  --ui-input: #ffffff;
  --ui-primary: #0f172a;
  --ui-primary-foreground: #f8fafc;
  --ui-secondary: #f1f5f9;
  --ui-secondary-foreground: #0f172a;
  --ui-destructive: #dc2626;
  --ui-destructive-foreground: #fef2f2;
  --ui-success: #15803d;
  --ui-warning: #b45309;
  --ui-info: #1d4ed8;
}

.dark,
:root[data-theme='dark'] {
  --ui-ring: rgba(226, 232, 240, 0.22);
  --ui-background: #0b1120;
  --ui-foreground: #e2e8f0;
  --ui-card: #111827;
  --ui-card-foreground: #e2e8f0;
  --ui-muted: #1e293b;
  --ui-muted-foreground: #94a3b8;
  --ui-border: #1e293b;
  --ui-input: #0f172a;
  --ui-primary: #e2e8f0;
  --ui-primary-foreground: #0b1120;
  --ui-secondary: #1e293b;
  --ui-secondary-foreground: #e2e8f0;
  --ui-destructive: #f87171;
  --ui-destructive-foreground: #450a0a;
  --ui-success: #4ade80;
  --ui-warning: #fbbf24;
  --ui-info: #60a5fa;
}

/* Base --------------------------------------------------------------- */

.ui-button,
.ui-input,
.ui-textarea {
  font-family: var(--ui-font);
  font-size: 0.875rem;
  line-height: 1.25rem;
}

.ui-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  white-space: nowrap;
  border-radius: var(--ui-radius);
  border: 1px solid transparent;
  padding: 0.5rem 1rem;
  font-weight: 500;
  cursor: pointer;
  transition:
    background-color 120ms ease,
    color 120ms ease,
    border-color 120ms ease;
}

.ui-button:focus-visible,
.ui-input:focus-visible,
.ui-textarea:focus-visible {
  outline: 2px solid transparent;
  box-shadow: 0 0 0 3px var(--ui-ring);
}

.ui-button:disabled {
  opacity: 0.55;
  pointer-events: none;
}

.ui-button--primary {
  background: var(--ui-primary);
  color: var(--ui-primary-foreground);
}

.ui-button--primary:hover:not(:disabled) {
  opacity: 0.9;
}

.ui-button--secondary {
  background: var(--ui-secondary);
  color: var(--ui-secondary-foreground);
}

.ui-button--secondary:hover:not(:disabled) {
  opacity: 0.85;
}

.ui-button--outline {
  background: transparent;
  border-color: var(--ui-border);
  color: var(--ui-foreground);
}

.ui-button--outline:hover:not(:disabled) {
  background: var(--ui-muted);
}

.ui-button--ghost {
  background: transparent;
  color: var(--ui-foreground);
}

.ui-button--ghost:hover:not(:disabled) {
  background: var(--ui-muted);
}

.ui-button--destructive {
  background: var(--ui-destructive);
  color: var(--ui-destructive-foreground);
}

.ui-button--destructive:hover:not(:disabled) {
  opacity: 0.9;
}

.ui-button--sm {
  height: 2rem;
  padding: 0 0.75rem;
  font-size: 0.8125rem;
}

.ui-button--md {
  height: 2.45rem;
}

.ui-button--lg {
  height: 2.75rem;
  padding: 0 1.5rem;
}

.ui-button--icon {
  height: 2.45rem;
  width: 2.45rem;
  padding: 0;
}

.ui-label {
  display: inline-block;
  font-family: var(--ui-font);
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--ui-foreground);
}

.ui-input,
.ui-textarea {
  display: block;
  width: 100%;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  background: var(--ui-input);
  color: var(--ui-foreground);
  padding: 0.5rem 0.75rem;
}

.ui-input::placeholder,
.ui-textarea::placeholder {
  color: var(--ui-muted-foreground);
}

.ui-input:disabled,
.ui-textarea:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ui-textarea {
  min-height: 5.5rem;
  resize: vertical;
}

.ui-card {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius);
  background: var(--ui-card);
  color: var(--ui-card-foreground);
  font-family: var(--ui-font);
}

.ui-card-header {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  padding: 1.25rem 1.25rem 0;
}

.ui-card-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
  line-height: 1.4;
}

.ui-card-description {
  margin: 0;
  font-size: 0.875rem;
  color: var(--ui-muted-foreground);
}

.ui-card-content {
  padding: 1.25rem;
}

.ui-card-footer {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0 1.25rem 1.25rem;
}

.ui-badge {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  border: 1px solid transparent;
  padding: 0.125rem 0.625rem;
  font-family: var(--ui-font);
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1.25rem;
}

.ui-badge--default {
  background: var(--ui-primary);
  color: var(--ui-primary-foreground);
}

.ui-badge--secondary {
  background: var(--ui-secondary);
  color: var(--ui-secondary-foreground);
}

.ui-badge--outline {
  border-color: var(--ui-border);
  color: var(--ui-foreground);
}

.ui-badge--success {
  background: color-mix(in srgb, var(--ui-success) 14%, transparent);
  color: var(--ui-success);
}

.ui-badge--warning {
  background: color-mix(in srgb, var(--ui-warning) 14%, transparent);
  color: var(--ui-warning);
}

.ui-alert {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  border: 1px solid var(--ui-border);
  border-left-width: 3px;
  border-radius: var(--ui-radius-sm);
  padding: 0.875rem 1rem;
  font-family: var(--ui-font);
  font-size: 0.875rem;
  color: var(--ui-foreground);
  background: var(--ui-card);
}

.ui-alert--info {
  border-left-color: var(--ui-info);
}

.ui-alert--success {
  border-left-color: var(--ui-success);
}

.ui-alert--warning {
  border-left-color: var(--ui-warning);
}

.ui-alert--error {
  border-left-color: var(--ui-destructive);
}

.ui-alert-title {
  font-weight: 600;
}

.ui-alert-description {
  color: var(--ui-muted-foreground);
}

.ui-separator {
  border: 0;
  background: var(--ui-border);
  margin: 0;
}

.ui-separator--horizontal {
  height: 1px;
  width: 100%;
}

.ui-separator--vertical {
  width: 1px;
  align-self: stretch;
}

.ui-skeleton {
  border-radius: var(--ui-radius-sm);
  background: linear-gradient(90deg, var(--ui-muted) 25%, var(--ui-border) 50%, var(--ui-muted) 75%);
  background-size: 200% 100%;
  animation: ui-skeleton-shimmer 1.4s ease-in-out infinite;
  min-height: 1rem;
}

@keyframes ui-skeleton-shimmer {
  from {
    background-position: 200% 0;
  }
  to {
    background-position: -200% 0;
  }
}

.ui-spinner {
  display: inline-block;
  width: 1.25rem;
  height: 1.25rem;
  border: 2px solid var(--ui-border);
  border-top-color: var(--ui-foreground);
  border-radius: 50%;
  animation: ui-spin 700ms linear infinite;
}

@keyframes ui-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ui-skeleton {
    animation: none;
  }

  .ui-spinner {
    animation-duration: 1.4s;
  }
}
`;

const REACT_IMPORT = `import * as React from 'react';
import { cn } from './cn';
import './ui.css';
`;

const BUTTON = `${REACT_IMPORT}
export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'destructive';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', className, type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn('ui-button', \`ui-button--\${variant}\`, \`ui-button--\${size}\`, className)}
      {...props}
    />
  );
});
`;

const INPUT = `${REACT_IMPORT}
export type InputProps = React.InputHTMLAttributes<HTMLInputElement>;

export const Input = React.forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, type = 'text', ...props },
  ref,
) {
  return <input ref={ref} type={type} className={cn('ui-input', className)} {...props} />;
});
`;

const TEXTAREA = `${REACT_IMPORT}
export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>;

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, ...props },
  ref,
) {
  return <textarea ref={ref} className={cn('ui-textarea', className)} {...props} />;
});
`;

const LABEL = `${REACT_IMPORT}
export type LabelProps = React.LabelHTMLAttributes<HTMLLabelElement>;

export const Label = React.forwardRef<HTMLLabelElement, LabelProps>(function Label(
  { className, ...props },
  ref,
) {
  return <label ref={ref} className={cn('ui-label', className)} {...props} />;
});
`;

const CARD = `${REACT_IMPORT}
export type CardProps = React.HTMLAttributes<HTMLDivElement>;

export function Card({ className, ...props }: CardProps) {
  return <div className={cn('ui-card', className)} {...props} />;
}

export function CardHeader({ className, ...props }: CardProps) {
  return <div className={cn('ui-card-header', className)} {...props} />;
}

export type CardTitleProps = React.HTMLAttributes<HTMLHeadingElement>;

export function CardTitle({ className, ...props }: CardTitleProps) {
  return <h3 className={cn('ui-card-title', className)} {...props} />;
}

export type CardDescriptionProps = React.HTMLAttributes<HTMLParagraphElement>;

export function CardDescription({ className, ...props }: CardDescriptionProps) {
  return <p className={cn('ui-card-description', className)} {...props} />;
}

export function CardContent({ className, ...props }: CardProps) {
  return <div className={cn('ui-card-content', className)} {...props} />;
}

export function CardFooter({ className, ...props }: CardProps) {
  return <div className={cn('ui-card-footer', className)} {...props} />;
}
`;

const BADGE = `${REACT_IMPORT}
export type BadgeVariant = 'default' | 'secondary' | 'outline' | 'success' | 'warning';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

export function Badge({ variant = 'default', className, ...props }: BadgeProps) {
  return <span className={cn('ui-badge', \`ui-badge--\${variant}\`, className)} {...props} />;
}
`;

const ALERT = `${REACT_IMPORT}
export type AlertVariant = 'info' | 'success' | 'warning' | 'error';

export interface AlertProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: AlertVariant;
}

export function Alert({ variant = 'info', className, ...props }: AlertProps) {
  return <div role="alert" className={cn('ui-alert', \`ui-alert--\${variant}\`, className)} {...props} />;
}

export function AlertTitle({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('ui-alert-title', className)} {...props} />;
}

export function AlertDescription({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('ui-alert-description', className)} {...props} />;
}
`;

const SEPARATOR = `${REACT_IMPORT}
export interface SeparatorProps extends React.HTMLAttributes<HTMLHRElement> {
  orientation?: 'horizontal' | 'vertical';
}

export function Separator({ orientation = 'horizontal', className, ...props }: SeparatorProps) {
  return (
    <hr
      role="separator"
      aria-orientation={orientation}
      className={cn('ui-separator', \`ui-separator--\${orientation}\`, className)}
      {...props}
    />
  );
}
`;

const SKELETON = `${REACT_IMPORT}
export type SkeletonProps = React.HTMLAttributes<HTMLDivElement>;

export function Skeleton({ className, ...props }: SkeletonProps) {
  return <div aria-hidden="true" className={cn('ui-skeleton', className)} {...props} />;
}
`;

const SPINNER = `${REACT_IMPORT}
export interface SpinnerProps extends React.HTMLAttributes<HTMLSpanElement> {
  label?: string;
}

export function Spinner({ label = 'Загрузка', className, ...props }: SpinnerProps) {
  return (
    <span role="status" aria-label={label} className={cn('ui-spinner', className)} {...props} />
  );
}
`;

const INDEX = `export { Button, type ButtonProps, type ButtonSize, type ButtonVariant } from './button';
export { Input, type InputProps } from './input';
export { Textarea, type TextareaProps } from './textarea';
export { Label, type LabelProps } from './label';
export {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  type CardDescriptionProps,
  type CardProps,
  type CardTitleProps,
} from './card';
export { Badge, type BadgeProps, type BadgeVariant } from './badge';
export { Alert, AlertDescription, AlertTitle, type AlertProps, type AlertVariant } from './alert';
export { Separator, type SeparatorProps } from './separator';
export { Skeleton, type SkeletonProps } from './skeleton';
export { Spinner, type SpinnerProps } from './spinner';
`;

const README = `# Angarika UI

Компоненты в стиле shadcn: код принадлежит вашему проекту, зависимостей
нет — только React и CSS-переменные.

- Стили: \`ui.css\` (токены + классы). Тёмная тема — \`.dark\` или
  \`[data-theme="dark"]\` на \`<html>\`.
- Компоненты — нативные элементы (\`button\`, \`input\`, \`label\`) с
  \`className\` и \`...props\`, поэтому работают с любой формой и
  \`aria-*\`.
- \`cn()\` — локальная склейка классов (замена \`clsx\`); Tailwind, Radix
  и CVA не нужны.

## Использование

\`\`\`tsx
import { Alert, AlertDescription, AlertTitle } from './components/ui';
import { Button } from './components/ui';
import { Card, CardContent, CardHeader, CardTitle } from './components/ui';
import { Input } from './components/ui';
\`\`\`

\`\`\`tsx
<Card>
  <CardHeader>
    <CardTitle>Вход</CardTitle>
  </CardHeader>
  <CardContent>
    <Input placeholder="E-mail" type="email" />
    <Button type="submit">Войти</Button>
  </CardContent>
</Card>
\`\`\`

## Кастомизация

- Меняйте токены в \`ui.css\` — компоненты подхватят цвет, радиус и шрифт.
- Меняйте классы вариантов (\`ui-button--outline\` и т.п.) или передавайте
  \`className\` из своего слоя.
- Компоненты можно свободно переписывать: это ваш код, а не зависимость.
`;

/** Полный набор файлов UI-кита: путь → содержимое. */
export function uiPackageFiles(): Record<string, string> {
  return {
    [`${UI_DIR}/cn.ts`]: CN,
    [`${UI_DIR}/ui.css`]: CSS,
    [`${UI_DIR}/button.tsx`]: BUTTON,
    [`${UI_DIR}/input.tsx`]: INPUT,
    [`${UI_DIR}/textarea.tsx`]: TEXTAREA,
    [`${UI_DIR}/label.tsx`]: LABEL,
    [`${UI_DIR}/card.tsx`]: CARD,
    [`${UI_DIR}/badge.tsx`]: BADGE,
    [`${UI_DIR}/alert.tsx`]: ALERT,
    [`${UI_DIR}/separator.tsx`]: SEPARATOR,
    [`${UI_DIR}/skeleton.tsx`]: SKELETON,
    [`${UI_DIR}/spinner.tsx`]: SPINNER,
    [`${UI_DIR}/index.ts`]: INDEX,
    [`${UI_DIR}/README.md`]: README,
  };
}
